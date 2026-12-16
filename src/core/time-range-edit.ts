import { NBSX_SAVE_TIMESTAMP, sizeBudget } from './clipboard-resources';
import type { ChordRange, ChordTrackGroup } from './chord-track';
import { MAX_PROJECT_TICK, expansionError, loopNoteCycles } from './expansion';
import { createMeterMap } from './meter';
import { cloneMidiEvent } from './midi-events';
import { validateProject } from './project';
import { idAllocator } from './session/identity';
import { createTempoMap } from './time';
import type { Pattern, Project, Region, StoredMidiEvent, TimeSignature } from './types';

export type TimeOperation = 'copy' | 'move' | 'remove' | 'gap';
export interface TimeEdit { operation: TimeOperation; start: number; end: number; destination?: number }
export interface TimePlan {
  ok: true; project: Project; target: number; length: number;
  regionIds: string[]; cuts: number; shift: number; affectedTracks: number;
}
type Result = TimePlan | { ok: false; reason: string };
type Slice = { from: number; to: number; shift: number; inserted?: boolean; copy?: boolean; silence?: boolean };
const valid = (tick: number) => Number.isInteger(tick) && tick >= 0 && tick <= MAX_PROJECT_TICK;
const inside = (tick: number, part: Slice) => tick >= part.from && tick < part.to;
const fail = (message: string): never => { throw new Error(message); };

/** The splice table is in OUTPUT order; all input coordinates refer to the unedited project. */
function spliceTable({ operation, start, end, destination = NaN }: TimeEdit) {
  const length = end - start;
  if (!valid(start) || !valid(end) || length <= 0) fail('请先在编曲标尺上拖出有效的循环范围。');
  if (operation !== 'remove' && !valid(destination)) fail('插入位置超出工程范围。');
  if (operation === 'move' && destination >= start && destination <= end) fail('移动目标需在循环范围之外，且不与端点重合。');
  const target = operation === 'remove' ? start : operation === 'move' && destination > end ? destination - length : destination;
  if (!valid(target + length)) fail('区段结束位置超出工程范围。');
  const table: Slice[] = [];
  const keep = (from: number, to = Infinity, shift = 0) => { if (from < to) table.push({ from, to, shift }); };
  const insert = () => table.push({ from: start, to: end, shift: target - start, inserted: true, copy: operation === 'copy' });
  switch (operation) {
    case 'copy':
      keep(0, destination); insert(); keep(destination, Infinity, length); break;
    case 'gap':
      keep(0, destination);
      // A gap borrows only the active rate/meter, not intervening changes or material.
      table.push({ from: destination, to: destination, shift: 0, silence: true });
      keep(destination, Infinity, length); break;
    case 'remove':
      keep(0, start); keep(end, Infinity, -length); break;
    case 'move':
      if (destination < start) {
        keep(0, destination); insert(); keep(destination, start, length); keep(end);
      } else {
        keep(0, start); keep(end, destination, -length); insert(); keep(destination);
      }
      break;
    default: fail('未知的区段编排操作。');
  }
  const boundaries = new Set(table.flatMap(s => [s.from, s.to]).filter(Number.isFinite));
  return { table, target, length, boundaries };
}

/** Include the effective state at both seams, even when neither seam has an explicit node. */
function spliceMap<T extends { tick: number }>(table: Slice[], events: T[], initial: T, same: (a: T, b: T) => boolean) {
  const sorted = [...events].sort((a, b) => a.tick - b.tick), out: T[] = [];
  if (sorted.some((x, i) => i > 0 && x.tick === sorted[i - 1].tick)) fail('同一时刻有多条速度或拍号事件，请先合并冲突节点。');
  for (const part of table) {
    const state = sorted.filter(item => item.tick <= part.from).at(-1) ?? initial, last = out.at(-1);
    const explicit = state.tick === part.from && !part.silence;
    if (!last || !same(state, last) || explicit && last.tick !== part.from + part.shift) out.push({ ...state, tick: part.from + part.shift });
    for (const item of sorted) if (item.tick > part.from && item.tick < part.to) out.push({ ...item, tick: item.tick + part.shift });
  }
  return out;
}

const sameMeter = (a: TimeSignature, b: TimeSignature) => a.numerator === b.numerator && a.denominator === b.denominator
  && (a.metronome ?? 24) === (b.metronome ?? 24) && (a.thirtyseconds ?? 8) === (b.thirtyseconds ?? 8);
const localMessage = (item: StoredMidiEvent) => ['text', 'lyrics', 'marker', 'cuePoint'].includes(item.event.type);
const regenerated = (item: StoredMidiEvent) => ['setTempo', 'timeSignature', 'endOfTrack'].includes(item.event.type);

function assertSafeCuts(project: Project, boundaries: Set<number>, table: Slice[], patterns: Map<string, Pattern>) {
  if (project.audioClips?.length || project.reference || project.audioWorkspace) fail('当前仅支持纯音符工程。含音频或参考轨，不能自动挪动秒制素材。');
  const locked = project.tracks.find(t => t.locked);
  if (locked) fail('全轨编排会涉及锁定轨道「' + locked.name + '」，请先解锁。');
  if (project.tracks.some(t => t.delay?.enabled)) fail('请先关闭轨道 Delay，避免回声尾部跨越切口。');
  const expansion = expansionError(project); if (expansion) fail(expansion);
  const stateError = '含动态 MIDI 控制、程序切换或调号等消息，暂不能安全重排；未移动任何内容。';
  for (const item of project.midi?.conductor ?? []) {
    if (!localMessage(item) && !regenerated(item) && item.tick !== 0) fail(stateError);
  }
  const tracks = new Map(project.tracks.map(t => [t.id, t]));
  const kits = new Map(project.drumPresets?.map(kit => [kit.id, new Map(kit.mappings.map(row => [
    row.trigger, row.notes.reduce((extent, hit) => Math.max(extent, (hit.offsetBeats + hit.durationBeats) * project.ppq), 0),
  ]))]));
  const meter = createMeterMap(project);
  for (const region of project.regions) {
    const track = tracks.get(region.trackId)!, pattern = patterns.get(region.patternId)!;
    const kit = track.drumPresetId ? kits.get(track.drumPresetId) : undefined;
    // Retain a static setup on the existing first source only; never duplicate a Program/CC reset.
    for (const item of pattern.midiEvents ?? []) {
      if (localMessage(item) || regenerated(item)) continue;
      const local = item.tick - region.offset;
      if (!region.loop && (local < 0 || local > region.length || local === region.length && region.midiEndExclusive)) continue;
      if (region.loop || local + region.start !== 0 ||
          table.filter(s => inside(0, s) && s.shift === 0).length !== 1 || table.some(s => inside(0, s) && s.shift !== 0)) fail(stateError);
    }
    for (const boundary of boundaries) {
      if (boundary <= region.start) continue;
      const prefix = Math.min(boundary - region.start, region.length);
      for (const note of pattern.notes) {
        // Checking only the last occurrence before a seam also covers long looped notes.
        const cycle = region.loop ? loopNoteCycles(note.tick, pattern.length, region.offset, prefix).last : 0;
        const onset = region.start + note.tick + cycle * pattern.length - region.offset;
        if (cycle < 0 || onset < region.start || onset >= region.start + prefix) continue;
        const extent = kit?.get(note.midi);
        if (kit && extent === undefined) fail('鼓组映射不完整，请先补齐实际子音符。');
        if (onset + Math.max(note.duration, extent ?? 0) > boundary + 1e-8)
          fail('「' + track.name + '」的长音或鼓组尾音跨过 ' + meter.format(boundary) + '。请调整切口或先修剪音符，不会自动截短。');
      }
    }
  }
}

function spliceChords(groups: ChordTrackGroup[], table: Slice[]) {
  const result: ChordTrackGroup[] = [];
  for (const part of table) {
    if (part.silence) continue;
    const shift = (chord: ChordRange) => ({ ...chord, start: chord.start + part.shift, end: chord.end + part.shift });
    for (const group of groups) {
      const start = Math.max(group.start, part.from), end = Math.min(group.end, part.to);
      if (end <= start) continue;
      const trimmed = group.trimSource ?? (start !== group.start || end !== group.end
        ? { start: group.start, end: group.end, chords: group.chords } : undefined);
      const chords = group.chords.flatMap(chord => chord.end <= start || chord.start >= end ? [] :
        [shift({ ...chord, start: Math.max(chord.start, start), end: Math.min(chord.end, end) })]);
      result.push({ ...group, start: start + part.shift, end: end + part.shift, chords,
        ...(trimmed && { trimSource: { start: trimmed.start + part.shift, end: trimmed.end + part.shift, chords: trimmed.chords.map(shift) } }) });
    }
  }
  return result;
}

function spliceMeta(next: Project, p: Project, table: Slice[], fresh: () => string) {
  if (p.markers) next.markers = table.flatMap(part => p.markers!.filter(m => inside(m.tick, part))
    .map(m => ({ ...m, tick: m.tick + part.shift, id: part.copy ? fresh() : m.id })));
  if (p.sections) {
    const used = new Set<string>();
    next.sections = table.flatMap(part => p.sections!.flatMap(section => {
      const start = Math.max(section.start, part.from), end = Math.min(section.start + section.length, part.to);
      if (start >= end) return [];
      const id = part.copy || used.has(section.id) ? fresh() : section.id;
      used.add(id);
      return [{ ...section, id, start: start + part.shift, length: end - start }];
    }));
  }
  if (p.chordTrack) next.chordTrack = spliceChords(p.chordTrack, table);
  if (p.midi) {
    const conductor = p.midi.conductor.flatMap(item => {
      // Tempo/meter are written from the live project maps. The raw MIDI asset stays intact.
      if (item.event.type === 'endOfTrack') {
        const section = table.find(s => !s.copy && inside(item.tick, s));
        return [{ ...item, tick: section ? item.tick + section.shift : table.at(-1)!.from + table.at(-1)!.shift }];
      }
      if (!localMessage(item) && !regenerated(item)) return [item];
      return table.flatMap(part => inside(item.tick, part)
        ? [{ ...item, tick: item.tick + part.shift, ...(part.copy && { id: fresh(), event: cloneMidiEvent(item.event) }) }]
        : []);
    });
    next.midi = { ...p.midi, conductor: conductor.sort((a, b) => a.tick - b.tick || a.order - b.order) };
  }
}

interface Piece { region: Region; clone?: Pattern; inserted: boolean }
const uuid = '00000000-0000-4000-8000-000000000000';

/** Enforce NBSX object and byte caps before generating independent pattern/Note IDs. */
function assertSaveBudget(next: Project, pieces: Piece[]) {
  const budget = sizeBudget();
  if (next.midi && !next.assets.find(a => a.id === next.midi!.sourceAssetId)?.data) fail('缺少嵌入的原始 MIDI，无法完整保存工程。');
  if (next.provenance?.kind === 'flp' && !next.assets.find(a => a.id === next.provenance!.metadata.sourceAssetId)?.data)
    fail('缺少嵌入的原始 FLP，无法完整保存工程。');
  budget.addJson({ ...next, modifiedAt: NBSX_SAVE_TIMESTAMP, tracks: [], patterns: [], regions: [], assets: [],
    ...(next.midi && { midi: { ...next.midi, conductor: [] } }) });
  budget.addItems(next.tracks);
  if (next.midi) budget.addItems(next.midi.conductor);
  let count = 0, notes = 0, messages = next.midi?.conductor.length ?? 0;
  const add = (pattern: Pattern, copy: boolean) => {
    if (count++) budget.comma();
    notes += pattern.notes.length; messages += pattern.midiEvents?.length ?? 0;
    if (count > 100000 || notes > 2000000 || messages > 2000000) fail('编排后片段源、音符或 MIDI 消息数量超过上限。');
    budget.addJson({ ...pattern, ...(copy && { id: uuid }), notes: [], ...(pattern.midiEvents && { midiEvents: [] }) });
    for (const list of [pattern.notes, pattern.midiEvents ?? []]) list.forEach((item, i) => {
      if (i) budget.comma();
      budget.addJson(copy ? { ...item, id: uuid } : item);
    });
  };
  for (const pattern of next.patterns) add(pattern, false);
  pieces.forEach(({ region, clone }, i) => {
    if (i) budget.comma();
    budget.addJson(region);
    if (clone) add(clone, true);
  });
  next.assets.forEach((asset, i) => { if (i) budget.comma(); budget.addAsset(asset); });
  budget.finish();
}

function spliceRegions(next: Project, p: Project, table: Slice[], patterns: Map<string, Pattern>, fresh: () => string) {
  const usage = new Map<string, number>(), kept = new Set<string>(), affected = new Set<string>();
  for (const r of p.regions) usage.set(r.patternId, (usage.get(r.patternId) ?? 0) + 1);
  const pieces: Piece[] = [];
  let cuts = 0;
  for (const r of p.regions) {
    const end = r.start + r.length;
    let emitted = false;
    if (!valid(end)) fail('原片段结束位置超出工程范围。');
    for (const part of table) {
      const begin = Math.max(r.start, part.from), finish = Math.min(end, part.to);
      if (begin >= finish) continue;
      const whole = begin === r.start && finish === end;
      const retain = !part.copy && !emitted;
      const clone = !retain || !whole && usage.get(r.patternId)! > 1;
      const region = { ...r, id: retain ? r.id : fresh(), patternId: clone ? fresh() : r.patternId,
        start: begin + part.shift, offset: r.offset + (begin - r.start), length: finish - begin,
        ...(finish < end && { midiEndExclusive: true }) };
      if (!valid(region.start + region.length) || !valid(region.offset)) fail('编排后片段或源偏移超过工程范围。');
      if (part.copy || !whole || part.shift) affected.add(r.trackId);
      if (!part.copy && emitted) cuts++;
      if (!part.copy) emitted = true;
      if (!clone) kept.add(r.patternId);
      if (pieces.length >= 100000) fail('编排后片段超过 10 万个。');
      pieces.push({ region, clone: clone ? patterns.get(r.patternId)! : undefined, inserted: !!part.inserted });
    }
    if (!emitted) affected.add(r.trackId);
  }
  next.patterns = p.patterns.filter(x => !usage.has(x.id) || kept.has(x.id));
  assertSaveBudget(next, pieces);
  for (const { region, clone } of pieces) {
    if (!clone) continue;
    if (region.chords) region.chords = region.chords.map(item => ({ ...item }));
    next.patterns.push({ ...clone, id: region.patternId,
      notes: clone.notes.map(note => ({ ...note, id: fresh(), ...(note.midiSource && { midiSource: { ...note.midiSource } }) })),
      ...(clone.midiEvents && { midiEvents: clone.midiEvents.map(item => ({ ...item, id: fresh(), event: cloneMidiEvent(item.event) })) }) });
  }
  next.regions = pieces.map(piece => piece.region);
  return { regionIds: pieces.filter(piece => piece.inserted).map(piece => piece.region.id), cuts, affectedTracks: affected.size };
}

/** Preview is an immutable, already-validated candidate. The UI commits this exact object, once. */
export function planTimeRange(project: Project, edit: TimeEdit): Result {
  try {
    validateProject(project);
    const { table, target, length, boundaries } = spliceTable(edit);
    const fresh = idAllocator(project), patterns = new Map(project.patterns.map(p => [p.id, p]));
    assertSafeCuts(project, boundaries, table, patterns);
    const next: Project = { ...project,
      tempos: spliceMap(table, project.tempos, { tick: 0, bpm: 120 }, (a, b) => a.bpm === b.bpm),
      timeSignatures: spliceMap(table, project.timeSignatures, { tick: 0, numerator: 4, denominator: 4 }, sameMeter),
      cycle: edit.operation === 'remove' ? undefined : {
        start: target, end: target + length, enabled: edit.operation !== 'gap' && !!project.cycle?.enabled,
      },
    };
    spliceMeta(next, project, table, fresh);
    const summary = spliceRegions(next, project, table, patterns, fresh);
    validateProject(next);
    const expansion = expansionError(next); if (expansion) fail(expansion);
    if (next.cycle?.enabled) {
      const tempo = createTempoMap(next);
      if (tempo.seconds(next.cycle.end) - tempo.seconds(next.cycle.start) < .05 - 1e-9)
        fail('编排后的循环不足 50 毫秒，请扩大范围或先停用循环。');
    }
    return { ok: true, project: next, target, length, shift: table.at(-1)!.shift, ...summary };
  } catch (error) {
    return { ok: false, reason: (error instanceof Error ? error.message : '无法安全编排区段。').replace(/^粘贴后工程/, '编排后工程') };
  }
}
