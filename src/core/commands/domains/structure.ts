import type { Project, Section } from '../../types';
import { audioClipWithRange } from '../../audio-region-edit';
import { requireEdit } from '../../session/origin';
import { createTempoMap } from '../../time';
import { splitRegionGroup } from '../../region-split';
import { duplicateRegion } from '../../project';
import { deleteRegionGroup } from '../../region-batch';
import { cloneItem, defineCommand as command, lookup, writableTrack, type Context } from '../command';
import { id, obj, one, str } from '../schema';
import { timeInput, calculatedTick, durationTicks, toTick } from '../time-input';

function editTiming<T extends { tick: number }>(
  rows: T[],
  fallback: T,
  start: number,
  end: number,
  dest: number | undefined,
  copy: boolean,
) {
  const source = [...rows].sort((a, b) => a.tick - b.tick);
  const at = (tick: number) => source.filter((v) => v.tick <= tick).at(-1) ?? fallback;
  const result = new Map(source.map((v) => [v.tick, v]));
  if (!copy) {
    for (const row of source) if (row.tick >= start && row.tick < end) result.delete(row.tick);
    if (start === 0) result.set(0, { ...at(0), tick: 0 });
    result.set(end, { ...at(end), tick: end });
  }
  if (dest !== undefined) {
    const last = dest + (end - start);
    for (const tick of result.keys()) if (tick >= dest && tick < last) result.delete(tick);
    result.set(dest, { ...at(start), tick: dest });
    for (const row of source) {
      if (row.tick <= start || row.tick >= end) continue;
      const tick = dest + (row.tick - start);
      result.set(tick, { ...row, tick });
    }
    result.set(last, { ...at(last), tick: last });
  }
  return [...result.values()].sort((a, b) => a.tick - b.tick);
}
function arrange(p: Project, s: Section, dest: number | undefined, copy: boolean, c: Context) {
  const start = s.start,
    end = start + s.length,
    inside = (tick: number) => tick >= start && tick < end,
    placedAt = (tick: number) => (dest ?? start) + (tick - start);
  if (dest === start && !copy) return { affected: [s.id] };
  const timing = createTempoMap(p),
    created: string[] = [],
    removed: string[] = [];
  // Cut crossing occurrences using the editor's expression-aware source offsets.
  for (const edge of copy ? [] : [start, end]) {
    const crossing = p.regions.filter((r) => r.start < edge && r.start + r.length > edge);
    for (const r of crossing) {
      writableTrack(p, r.trackId);
      c.charge(2 * lookup(p.patterns, r.patternId).notes.length);
    }
    if (crossing.length)
      requireEdit(splitRegionGroup(p, new Set(crossing.map((r) => r.id)), edge), 'VALIDATION_FAILED', '区段边界拆分失败');
  }
  const regions = p.regions.filter((r) => (copy ? r.start < end && r.start + r.length > start : inside(r.start)));
  for (const r of regions) {
    writableTrack(p, r.trackId);
    if (copy) {
      c.charge(lookup(p.patterns, r.patternId).notes.length);
      const begin = Math.max(r.start, start),
        finish = Math.min(r.start + r.length, end),
        clone = duplicateRegion(p, r.id, c.fresh)!;
      clone.start = placedAt(begin);
      clone.offset = r.offset + (begin - r.start);
      clone.length = begin === r.start && finish === r.start + r.length ? r.length : finish - begin;
      if (finish < r.start + r.length) clone.midiEndExclusive = true;
      created.push(clone.id, clone.patternId);
    } else if (dest !== undefined) r.start = placedAt(r.start);
  }
  if (dest === undefined && regions.length) {
    requireEdit(deleteRegionGroup(p, new Set(regions.map((r) => r.id))), 'VALIDATION_FAILED', '删除区段片段失败');
    removed.push(...regions.map((r) => r.id));
  }
  if (p.audioClips) {
    const epsilon = 1e-6;
    const deletedClips = new Set<string>();
    p.audioClips = p.audioClips.flatMap((clip) => {
      const begin = timing.seconds(clip.start),
        finish = begin + clip.durationSeconds,
        left = Math.max(begin, timing.seconds(start)),
        right = Math.min(finish, timing.seconds(end));
      if (right <= left || (right - left <= epsilon && (copy || dest !== undefined))) return [clip];
      writableTrack(p, clip.trackId);
      const part = (from: number, to: number, tick: number, id: string) => audioClipWithRange({ ...cloneItem(clip), id }, {
        start: tick,
        offsetSeconds: clip.offsetSeconds + (from - begin),
        durationSeconds: to - from,
      }, true);
      const tick = clip.start < start ? start : clip.start;
      if (copy) {
        const clone = part(left, right, placedAt(tick), c.fresh());
        created.push(clone.id);
        return [clip, clone];
      }
      const chunks: typeof clip[] = [];
      const append = (from: number, to: number, at: number) => {
        if (to - from <= epsilon) return;
        const id = chunks.length ? c.fresh() : clip.id;
        if (chunks.length) created.push(id);
        chunks.push(part(from, to, at, id));
      };
      append(begin, left, clip.start);
      if (dest !== undefined) append(left, right, placedAt(tick));
      append(right, finish, end);
      if (!chunks.length) deletedClips.add(clip.id);
      return chunks;
    });
    if (deletedClips.size) {
      removed.push(...deletedClips);
      for (const track of p.tracks) {
        if (!track.audioGroup || !deletedClips.has(track.audioGroup.sourceClipId)) continue;
        writableTrack(p, track.id);
        // Keep the group and its children valid in NBSX v2, which requires a string.
        track.audioGroup.sourceClipId = '';
      }
    }
  }
  if (p.markers)
    p.markers = p.markers.flatMap((m) =>
      !inside(m.tick)
        ? [m]
        : copy
          ? [m, { ...m, id: c.fresh(), tick: placedAt(m.tick) }]
          : dest === undefined
            ? []
            : [{ ...m, tick: placedAt(m.tick) }],
    );
  if (p.midi)
    p.midi.conductor = p.midi.conductor.flatMap((e) =>
      !inside(e.tick) || e.event.type === 'endOfTrack'
        ? [e]
        : copy
          ? [e, { ...e, id: c.fresh(), tick: placedAt(e.tick) }]
          : dest === undefined
            ? []
            : [{ ...e, tick: placedAt(e.tick) }],
    );
  p.tempos = editTiming(p.tempos, { tick: 0, bpm: 120 }, start, end, dest, copy);
  p.timeSignatures = editTiming(p.timeSignatures, { tick: 0, numerator: 4, denominator: 4 }, start, end, dest, copy);
  if (copy) {
    const clone = { ...s, id: c.fresh(), start: dest! };
    p.sections!.push(clone);
    created.unshift(clone.id);
  } else if (dest === undefined) {
    p.sections = p.sections!.filter((v) => v.id !== s.id);
    removed.push(s.id);
  } else s.start = dest;
  return { created, removed, affected: [s.id] };
}
const kind = one('intro', 'verse', 'chorus', 'bridge', 'outro', 'custom');
export const structureCommands = [
  command('marker.create', '添加定位标记', obj({ at: timeInput, name: str() }, { color: str(64) }), (p, a, c) => {
    const m = { id: c.fresh(), tick: toTick(p, a.at), name: a.name, color: a.color };
    (p.markers ??= []).push(m);
    return { created: [m.id] };
  }),
  command('marker.rename', '重命名定位标记', obj({ markerId: id, name: str() }), (p, a) => {
    lookup(p.markers, a.markerId).name = a.name;
    return { affected: [a.markerId] };
  }),
  command('marker.move', '移动定位标记', obj({ markerId: id, at: timeInput }), (p, a) => {
    lookup(p.markers, a.markerId).tick = toTick(p, a.at);
    return { affected: [a.markerId] };
  }),
  command('marker.delete', '删除定位标记', obj({ markerId: id }), (p, a) => {
    lookup(p.markers, a.markerId);
    p.markers = p.markers!.filter((m) => m.id !== a.markerId);
    return { removed: [a.markerId] };
  }),
  command(
    'section.create',
    '添加曲式区段',
    obj({ start: timeInput, length: timeInput, name: str() }, { kind, color: str(64) }),
    (p, a, c) => {
      const start = calculatedTick(p, a.start);
      const s = { ...a, id: c.fresh(), start: Math.round(start), length: durationTicks(p, a.length, start, a.start) };
      (p.sections ??= []).push(s);
      return { created: [s.id] };
    },
  ),
  command('section.rename', '重命名区段', obj({ sectionId: id, name: str() }), (p, a) => {
    lookup(p.sections, a.sectionId).name = a.name;
    return { affected: [a.sectionId] };
  }),
  ...(['move', 'duplicate'] as const).map((mode) =>
    command(
      'section.' + mode,
      mode === 'move' ? '移动区段' : '复制区段',
      obj({ sectionId: id, start: timeInput }),
      (p, a, c) => arrange(p, lookup(p.sections, a.sectionId), toTick(p, a.start), mode === 'duplicate', c),
    ),
  ),
  command('section.delete', '删除区段', obj({ sectionId: id }), (p, a, c) =>
    arrange(p, lookup(p.sections, a.sectionId), undefined, false, c),
  ),
  command('section.setCycleTo', '循环试听区段', obj({ sectionId: id }), (p, a) => {
    const s = lookup(p.sections, a.sectionId);
    p.cycle = { start: s.start, end: s.start + s.length, enabled: true };
    return { affected: [s.id] };
  }),
];
