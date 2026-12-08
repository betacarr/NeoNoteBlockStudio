import { cloneItem, defineCommand as command, lookup, writableTrack, writablePattern, writableRegion } from '../command';
import { bool, id, num, obj, one, str, validateArgs } from '../schema';
import { timeInput, calculatedTick, durationTicks, toTick } from '../time-input';
import { duplicateRegion, newTrack } from '../../project';
import { audioTrackChildren } from '../../audio-clips';
import type { Track } from '../../types';
import { allocateTrackMidiChannel, deleteTrack, inspectTrackMove, moveTrackInView, trackDeleteScope } from '../../track-management';
import { deleteRegionGroup } from '../../region-batch';
import { splitRegionGroup } from '../../region-split';
import { moveRegion } from '../../region-transfer';
import { requireEdit } from '../../session/origin';

const mix = { volume: num(0, 4), pan: num(-1, 1), muted: bool, solo: bool };
const mixSchema = obj({}, mix);
export function applyMixerTrack(track: Track, patch: Partial<Track>, user = false) {
  validateArgs(mixSchema, patch);
  requireEdit(!track.locked || (user && patch.volume === undefined && patch.pan === undefined), 'LOCKED', '轨道已锁定');
  Object.assign(track, patch);
}
const color = str(64);
export const arrangementCommands = [
  command('mixer.setTrack', '调整混音器轨道', obj({ trackId: id, patch: mixSchema }), (p, a, c) => {
    applyMixerTrack(lookup(p.tracks, a.trackId), a.patch, c.origin !== 'agent');
    return { affected: [a.trackId] };
  }),
  command(
    'track.create',
    '创建轨道',
    obj({ name: str() }, { instrumentId: id, kind: one('notes', 'audio'), color }),
    (p, a, c) => {
      const ins = lookup(p.instruments, a.instrumentId ?? 'harp');
      const t = {
        ...newTrack(a.name, p.tracks.length, ins.id),
        ...a,
        id: c.fresh(),
        midiChannel: allocateTrackMidiChannel(p),
      };
      p.tracks.push(t);
      return { created: [t.id] };
    },
  ),
  command(
    'track.update',
    '调整轨道',
    obj({ trackId: id, patch: obj({}, { name: str(), color, instrumentId: id, locked: bool, ...mix }) }),
    (p, a, c) => {
      const t = lookup(p.tracks, a.trackId);
      if (c.origin === 'agent' || Object.keys(a.patch).some((k) => !['locked', 'muted', 'solo'].includes(k)))
        writableTrack(p, t.id);
      if (a.patch.instrumentId) lookup(p.instruments, a.patch.instrumentId);
      Object.assign(t, a.patch);
      return { affected: [t.id] };
    },
  ),
  command('track.delete', '删除轨道', obj({ trackId: id }), (p, a) => {
    writableTrack(p, a.trackId);
    const scope = trackDeleteScope(p, a.trackId);
    requireEdit(!scope.lockReason, 'LOCKED', scope.lockReason);
    requireEdit(deleteTrack(p, a.trackId), 'VALIDATION_FAILED', '无法删除轨道');
    return { removed: [...scope.affected] };
  }),
  command('track.reorder', '移动轨道', obj({ trackId: id, direction: one(-1, 1) }), (p, a) => {
    writableTrack(p, a.trackId);
    const move = inspectTrackMove(p, a.trackId, a.direction);
    requireEdit(move.ok, 'VALIDATION_FAILED', '轨道无法移到该位置');
    writableTrack(p, move.targetId);
    for (const id of [a.trackId, move.targetId]) for (const child of audioTrackChildren(p.tracks, id)) writableTrack(p, child.id);
    requireEdit(moveTrackInView(p, a.trackId, a.direction), 'VALIDATION_FAILED', '轨道无法移到该位置');
    return { affected: [a.trackId] };
  }),
  command('track.duplicate', '独立复制轨道', obj({ trackId: id }), (p, a, c) => {
    const t = writableTrack(p, a.trackId), group = [t, ...audioTrackChildren(p.tracks, t.id)];
    const tracks = new Map(group.map(track => [track.id, c.fresh()])), clips = new Map<string, string>(),
      created: string[] = [];
    for (const src of group) {
      writableTrack(p, src.id);
      const copy = { ...cloneItem(src), id: tracks.get(src.id)!, name: src.name + ' 副本', midiChannel: allocateTrackMidiChannel(p) };
      if (src.parentTrackId) copy.parentTrackId = tracks.get(src.parentTrackId) ?? src.parentTrackId;
      p.tracks.push(copy);
      created.push(copy.id);
    }
    for (const src of [...p.regions])
      if (tracks.has(src.trackId)) {
        c.charge(lookup(p.patterns, src.patternId).notes.length);
        const copy = duplicateRegion(p, src.id, c.fresh)!;
        copy.start = src.start;
        copy.trackId = tracks.get(src.trackId)!;
        created.push(copy.id, copy.patternId);
      }
    const sources = (p.audioClips ?? []).filter((clip) => tracks.has(clip.trackId));
    for (const src of sources) clips.set(src.id, c.fresh());
    for (const src of sources) {
      const copy = { ...cloneItem(src), id: clips.get(src.id)!, trackId: tracks.get(src.trackId)! };
      if (copy.separation)
        copy.separation.sourceClipId = clips.get(copy.separation.sourceClipId) ?? copy.separation.sourceClipId;
      p.audioClips!.push(copy);
      created.push(copy.id);
    }
    for (const { audioGroup } of p.tracks.slice(-group.length))
      if (audioGroup) audioGroup.sourceClipId = clips.get(audioGroup.sourceClipId) ?? audioGroup.sourceClipId;
    return { created };
  }),
  command('pattern.create', '创建片段源', obj({ name: str(), length: timeInput }), (p, a, c) => {
    const pattern = { id: c.fresh(), name: a.name, length: toTick(p, a.length), notes: [] };
    p.patterns.push(pattern);
    return { created: [pattern.id] };
  }),
  command('pattern.rename', '重命名片段源', obj({ patternId: id, name: str() }), (p, a) => {
    writablePattern(p, a.patternId).name = a.name;
    return { affected: [a.patternId] };
  }),
  command('pattern.setLength', '调整片段源长度', obj({ patternId: id, length: timeInput }), (p, a) => {
    writablePattern(p, a.patternId).length = toTick(p, a.length);
    return { affected: [a.patternId] };
  }),
  command(
    'region.create',
    '创建片段',
    obj(
      { trackId: id, patternId: id, start: timeInput },
      { length: timeInput, offset: timeInput, loop: bool, name: str(), color },
    ),
    (p, a, c) => {
      const t = writableTrack(p, a.trackId),
        pat = lookup(p.patterns, a.patternId);
      requireEdit(t.kind !== 'audio', 'VALIDATION_FAILED', '音符片段需要音符轨道');
      const start = calculatedTick(p, a.start);
      const r = {
        id: c.fresh(),
        trackId: t.id,
        patternId: pat.id,
        start: Math.round(start),
        length: durationTicks(p, a.length ?? pat.length, start, a.start),
        offset: toTick(p, a.offset ?? 0),
        loop: a.loop ?? false,
        ...(a.name ? { name: a.name } : {}),
        ...(a.color ? { color: a.color } : {}),
      };
      p.regions.push(r);
      return { created: [r.id] };
    },
  ),
  command('region.rename', '重命名片段', obj({ regionId: id, name: str() }, { color }), (p, a) => {
    const region = writableRegion(p, a.regionId);
    region.name = a.name;
    if (a.color !== undefined) region.color = a.color;
    return { affected: [region.id] };
  }),
  command('region.move', '移动片段', obj({ regionId: id, start: timeInput }, { trackId: id }), (p, a) => {
    const r = writableRegion(p, a.regionId),
      t = writableTrack(p, a.trackId ?? r.trackId);
    requireEdit(moveRegion(p, r.id, t.id, toTick(p, a.start)), 'VALIDATION_FAILED', '无法移动片段');
    return { affected: [r.id] };
  }),
  command('region.resize', '调整片段长度', obj({ regionId: id, length: timeInput }, { offset: timeInput }), (p, a) => {
    const r = writableRegion(p, a.regionId);
    r.length = durationTicks(p, a.length, r.start);
    if (a.offset !== undefined) r.offset = toTick(p, a.offset);
    return { affected: [r.id] };
  }),
  command('region.setLoop', '调整片段循环', obj({ regionId: id, loop: bool }), (p, a) => {
    writableRegion(p, a.regionId).loop = a.loop;
    return { affected: [a.regionId] };
  }),
  command('region.split', '拆分片段', obj({ regionId: id, at: timeInput }), (p, a, c) => {
    const r = writableRegion(p, a.regionId);
    c.charge(
      lookup(p.patterns, r.patternId).notes.length *
        (p.regions.some((other) => other.id !== r.id && other.patternId === r.patternId) ? 2 : 1),
    );
    const result = splitRegionGroup(p, new Set([r.id]), toTick(p, a.at));
    requireEdit(result, 'VALIDATION_FAILED', '无法在此处拆分');
    return { affected: [r.id], created: result.pairs.map((pair) => pair.rightId) };
  }),
  command('region.duplicate', '独立复制片段', obj({ regionId: id }, { start: timeInput }), (p, a, c) => {
    const r = writableRegion(p, a.regionId);
    c.charge(lookup(p.patterns, r.patternId).notes.length);
    const copy = duplicateRegion(p, r.id, c.fresh)!;
    if (a.start !== undefined) copy.start = toTick(p, a.start);
    return { created: [copy.id, copy.patternId] };
  }),
  command('region.makeUnique', '创建独立片段源', obj({ regionId: id }), (p, a, c) => {
    const r = writableRegion(p, a.regionId);
    if (!p.regions.some((v) => v.id !== r.id && v.patternId === r.patternId)) return { affected: [r.id] };
    c.charge(lookup(p.patterns, r.patternId).notes.length);
    const copy = duplicateRegion(p, r.id, c.fresh)!;
    r.patternId = copy.patternId;
    p.regions.pop();
    return { affected: [r.id], created: [r.patternId] };
  }),
  command('region.delete', '删除片段', obj({ regionId: id }), (p, a) => {
    writableRegion(p, a.regionId);
    requireEdit(deleteRegionGroup(p, new Set([a.regionId])), 'VALIDATION_FAILED', '无法删除片段');
    return { removed: [a.regionId] };
  }),
];
