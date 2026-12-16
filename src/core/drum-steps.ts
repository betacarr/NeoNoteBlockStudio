import { current as snapshot, isDraft } from 'immer';
import { createAuditionProject } from './audition-project';
import { MAX_PROJECT_TICK } from './expansion';
import { createMeterMap, type MeterMap } from './meter';
import { applyNoteEdit } from './note-edit';
import { newNote, validateProject } from './project';
import { idAllocator } from './session/identity';
import type { DrumMapping, Note, Pattern, Project, Region, Track } from './types';

export const stepRates = [8, 12, 16, 24, 32] as const;
export type StepRate = (typeof stepRates)[number];
export type Paint = 'add' | 'erase' | 'accent' | 'velocity';
export type StepDraft = ReadonlyMap<string, Note | null>;
export interface DrumSource {
  project: Project; track: Track; pattern: Pattern; region: Region; meter: MeterMap;
  rows: DrumMapping[]; original: ReadonlyMap<string, Note>; unisons: ReadonlySet<string>;
  lastTick: number; fresh: () => string;
}
export interface StepColumn {
  index: number; tick: number; local: number; duration: number; editable: boolean; beat: boolean;
}
export interface DrumPage {
  start: number; end: number; bar: number; numerator: number; denominator: number;
  columns: StepColumn[]; previous?: number; next?: number; rate: StepRate;
}
export const stepKey = (midi: number, local: number) => midi + ':' + local;

/** A grid edits the trigger notes, never the mapped sounds or preset itself. */
export function openDrumSource(project: Project, ids: ReadonlySet<string>, visible?: ReadonlySet<string>): DrumSource {
  if (ids.size !== 1) throw new Error('请选择一个鼓组片段，再打开步进编辑。');
  const region = project.regions.find(r => ids.has(r.id));
  const track = project.tracks.find(t => t.id === region?.trackId);
  const pattern = project.patterns.find(p => p.id === region?.patternId);
  if (!track || !pattern || !region || track.kind === 'audio' || !track.drumPresetId)
    throw new Error('请先用「添加轨道」新建鼓组，或给当前轨道指定鼓组映射。');
  if (track.locked || visible && !visible.has(track.id)) throw new Error('轨道被锁定或隐藏，请解锁并展开后再编辑。');
  if (region.loop) throw new Error('该片段开启了循环。请先关闭循环，避免改动多个重复位置。');
  if (project.regions.some(r => r.id !== region.id && r.patternId === pattern.id))
    throw new Error('多个片段共用此音符源。请使用独立副本，避免联动其他片段。');
  validateProject(project);
  const kit = project.drumPresets?.find(p => p.id === track.drumPresetId);
  if (!kit?.mappings.length) throw new Error('鼓组还没有触发行，请先设置鼓组映射。');
  const lastTick = region.start + Math.min(region.length, pattern.length - region.offset);
  if (lastTick <= region.start || lastTick > MAX_PROJECT_TICK) throw new Error('片段与音符源没有可写的交集，或时间范围超限。');
  const original = new Map<string, Note>(), unisons = new Set<string>();
  for (const note of pattern.notes) {
    const key = stepKey(note.midi, note.tick);
    if (original.has(key)) unisons.add(key);
    else original.set(key, note);
  }
  return { project, track, pattern, region, rows: kit.mappings, original, unisons,
    lastTick, meter: createMeterMap(project), fresh: idAllocator(project) };
}

/** Re-anchor each bar on its exact musical start, as in MeterMap.quantize.
 * The last partial step never extends a cropped region or changes the following bar. */
export function drumPage(s: DrumSource, anchor: number, rate: StepRate): DrumPage {
  if (!stepRates.includes(rate) || !Number.isFinite(anchor)) throw new Error('步长或位置无效。');
  const tick = Math.max(s.region.start, Math.min(s.lastTick - 1, Math.round(anchor)));
  const point = s.meter.at(tick), size = s.project.ppq * 4 / rate;
  if (size < 1) throw new Error('工程 PPQ 太低，无法区分这些步进位置。请选较大的音符时值。');
  const segment = s.meter.segments.filter(item => item.tick <= tick).at(-1)!;
  const origin = segment.tick + (point.bar - segment.bar) * segment.barTicks;
  const at = (index: number) => Math.round(origin + index * size);
  const step = Math.max(0, Math.ceil((tick + .5 - origin) / size) - 1), first = Math.floor(step / 16) * 16;
  const columns: StepColumn[] = [];
  for (let i = first; i < first + 16 && at(i) < point.barEnd; i++) {
    const cell = at(i), end = Math.min(at(i + 1), point.barEnd, s.lastTick);
    columns.push({ index:i, tick:cell, local:cell - s.region.start + s.region.offset, duration:Math.max(0, end - cell),
      editable:cell >= s.region.start && cell < s.lastTick && cell < end, beat:s.meter.at(cell).beatStart === cell });
  }
  const start = Math.max(at(first), s.region.start), end = Math.min(at(first+16), point.barEnd, s.lastTick);
  if (!columns.length || end <= start) throw new Error('当前小节无法表示此步长，请调整 PPQ 或拍号。');
  return { start, end, bar:point.bar, numerator:point.numerator, denominator:point.denominator, rate, columns,
    previous: start > s.region.start ? start-1 : undefined, next: end < s.lastTick ? end : undefined };
}

export function stepNote(s: DrumSource, draft: StepDraft, midi: number, local: number) {
  const key = stepKey(midi, local);
  return draft.has(key) ? draft.get(key) ?? undefined : s.original.get(key);
}

/** One stroke, possibly across several cells on the same row. Immutable for draft undo.
 * Repainting a removed hit restores its metadata; stacked hits are deliberately read-only. */
export function paintDrumSteps(s: DrumSource, draft: StepDraft, page: DrumPage, midi: number, indexes: readonly number[],
    action: Paint, velocity = .8): StepDraft {
  if (!s.rows.some(row => row.trigger === midi)) throw new Error('请选择有效的鼓组触发行。');
  if (!Number.isFinite(velocity) || velocity < .01 || velocity > 1) throw new Error('力度超出范围。');
  const next = new Map(draft);
  for (const index of new Set(indexes)) {
    const col = page.columns[index];
    if (!col?.editable || col.tick < s.region.start || col.tick >= s.lastTick || col.local < s.region.offset ||
        col.local !== col.tick - s.region.start + s.region.offset || col.duration <= 0 || col.tick + col.duration > s.lastTick)
      throw new Error('操作超出片段可写范围。');
    const key = stepKey(midi, col.local);
    if (s.unisons.has(key)) continue;
    const old = s.original.get(key), current = stepNote(s, draft, midi, col.local);
    if (action === 'erase') {
      if (old) next.set(key, null); else next.delete(key);
      continue;
    }
    if (action === 'add' && current || action === 'velocity' && !current) continue;
    const note = current ?? old ?? { ...newNote(col.local, midi, col.duration), id: s.fresh() };
    const amount = action === 'accent' ? 1 : action === 'velocity' ? velocity : old?.velocity ?? velocity;
    if (old && amount === old.velocity) next.delete(key);
    else if (!current || current.velocity !== amount) next.set(key, { ...note, velocity: amount });
  }
  if (next.size === draft.size && [...next].every(([key, value]) => value === draft.get(key))) return draft;
  return next;
}

export function draftNotes(s: DrumSource, draft: StepDraft): Note[] {
  const out: Note[] = [];
  for (const n of s.pattern.notes) {
    const key = stepKey(n.midi, n.tick);
    if (!draft.has(key) || s.unisons.has(key)) out.push(n);
    else if (draft.get(key)) out.push(draft.get(key)!);
  }
  for (const [key, n] of draft) if (n && !s.original.has(key)) out.push(n);
  return out;
}

/** Recheck the target and every changed position before entering the shared note validator. */
export function commitDrumSteps(project: Project, s: DrumSource, draft: StepDraft) {
  if (!draft.size) return false;
  const { region, pattern, track } = s;
  const live = isDraft(project) ? snapshot(project) : project;
  if (live !== s.project) throw new Error('工程已变化，请重新打开鼓组步进。');
  const current = openDrumSource(live, new Set([region.id]));
  if (project.id !== s.project.id || current.pattern.id !== pattern.id || current.track.id !== track.id ||
      current.region.start !== region.start || current.region.offset !== region.offset || current.lastTick !== s.lastTick ||
      current.track.drumPresetId !== track.drumPresetId) throw new Error('鼓组或片段已变化，请重新打开。');
  for (const [key, value] of draft) {
    const previous = current.original.get(key), note = value ?? previous;
    if (!note || current.unisons.has(key) || stepKey(note.midi, note.tick) !== key ||
        !current.rows.some(row => row.trigger === note.midi) || note.tick < region.offset ||
        note.tick >= region.offset + current.lastTick - region.start || (!previous && note.tick + note.duration > pattern.length) ||
        (!previous && note.tick + note.duration > region.offset + region.length) ||
        previous?.id !== s.original.get(key)?.id || previous && value && previous.id !== value.id)
      throw new Error('有步骤超出片段或触发键范围，整次操作未写入。');
  }
  return applyNoteEdit(project, { patternId:pattern.id, regionId:region.id, trackId:track.id }, draftNotes(current, draft));
}

export function stepPreview(s: DrumSource, draft: StepDraft, page: DrumPage, oneRow?: number) {
  const start = page.start, end = page.end;
  const notes = oneRow === undefined ? draftNotes(s, draft).flatMap(note => {
    const at = s.region.start + (note.tick - s.region.offset);
    return at < start || at >= end ? [] : [{ ...note, tick: at - start }];
  }) : [newNote(0, oneRow, 1)];
  if (!notes.length) throw new Error('本页暂无鼓点。');
  const mapped = new Map(s.rows.map(row => [row.trigger,row.notes.length]));
  let hits = 0;
  for (const note of notes) {
    const count = mapped.get(note.midi);
    if (!count) throw new Error('本页包含未配置的触发键 MIDI ' + note.midi + '，请先补齐鼓组映射。');
    // Bound the interactive preview before expanding an imported stack of sub-hits.
    // Editing, project playback, and export still use the normal project budget.
    hits += count;
    if (hits > 65536) throw new Error('本页映射后的击打过多，请选用更细的步长缩短试听范围。');
  }
  const project = createAuditionProject(s.project, s.track, notes[0].midi, undefined, start);
  project.patterns[0].notes = notes;
  project.regions[0].length = project.patterns[0].length = Math.max(1, end - start);
  return project;
}
