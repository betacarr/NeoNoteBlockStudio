import { createDefaultDelay, TAP_ORDERS } from '../../delay';
import { audioClipWithRange } from '../../audio-region-edit';
import { requireEdit } from '../../session/origin';
import { defineCommand as command, lookup, writableTrack } from '../command';
import { bool, id, num, obj, one, str } from '../schema';
import { timeInput, toTick } from '../time-input';
import { audioProfile } from '../../../audio/profiles';

const bpm = num(0.01, 10000),
  unit = num(0, 1),
  seconds = num(0, 7200);
const delayFields = {
  enabled: bool,
  mode: one('gate', 'tail'),
  timeUnit: one('beats', 'seconds'),
  interval: num(0.001, 256),
  feedback: unit,
  wet: unit,
  panAmount: unit,
  panMode: one(...TAP_ORDERS),
  attack: num(0, 256),
  decay: num(0, 256),
  sustain: unit,
  release: num(0, 256),
  releaseOffset: num(-256, 256),
  tail: num(0, 256),
};
const byTick = (a: { tick: number }, b: { tick: number }) => a.tick - b.tick;
function setTimingEvent<T extends { tick: number }>(rows: T[], event: T): T[] {
  const matches = rows.filter(row => row.tick === event.tick);
  // Playback resolves coincident events to the last one. Keep its MIDI metadata.
  const effective = matches.at(-1);
  if (effective) Object.assign(effective, event);
  else rows.push(event);
  const result = matches.length > 1 ? rows.filter(row => row.tick !== event.tick || row === effective) : rows;
  return result.sort(byTick);
}
export const backendName = one('minecraft', 'soundfont');
export const projectCommands = [
  command(
    'project.setMeta',
    '修改工程信息',
    obj({}, { name: str(), author: str(1024, 0), description: str(16384, 0) }),
    (p, a) => {
      Object.assign(p, a);
      return { affected: [p.id] };
    },
  ),
  command(
    'project.setAudio',
    '修改声音设置',
    obj({}, { profileId: id, mode: one('vanilla', 'studio'), masterGain: num(0, 2) }),
    (p, a) => {
      if (a.profileId) requireEdit(audioProfile(a.profileId).id === a.profileId, 'NOT_FOUND', '找不到声音配置');
      Object.assign(p.audio, a);
      return { affected: [p.id] };
    },
  ),
  ...(['set', 'add'] as const).map((mode) =>
    command('tempo.' + mode, '设置速度', obj({ bpm }, { at: timeInput }), (p, a) => {
      const tick = toTick(p, a.at ?? 0);
      requireEdit(mode === 'set' || !p.tempos.some(t => t.tick === tick), 'VALIDATION_FAILED', '该位置已有速度事件');
      p.tempos = setTimingEvent(p.tempos, { tick, bpm: a.bpm });
      return { affected: [p.id] };
    }),
  ),
  ...(['tempo', 'meter'] as const).map((kind) =>
    command(kind + '.remove', '删除时间事件', obj({ at: timeInput }), (p, a) => {
      const tick = toTick(p, a.at);
      requireEdit(tick !== 0, 'VALIDATION_FAILED', '工程需要保留起始时间事件');
      const rows = kind === 'tempo' ? p.tempos : p.timeSignatures;
      requireEdit(rows.some(t => t.tick === tick), 'NOT_FOUND', '该位置没有时间事件');
      if (kind === 'tempo') p.tempos = p.tempos.filter(t => t.tick !== tick);
      else p.timeSignatures = p.timeSignatures.filter(t => t.tick !== tick);
      return { affected: [p.id] };
    }),
  ),
  command(
    'meter.add',
    '设置拍号',
    obj({ at: timeInput, numerator: num(1, 255, true), denominator: num(1, 32768, true) }),
    (p, a) => {
      const tick = toTick(p, a.at),
        event = { tick, numerator: a.numerator, denominator: a.denominator };
      p.timeSignatures = setTimingEvent(p.timeSignatures, event);
      return { affected: [p.id] };
    },
  ),
  command('cycle.set', '设置循环范围', obj({ start: timeInput, end: timeInput }, { enabled: bool }), (p, a) => {
    p.cycle = { start: toTick(p, a.start), end: toTick(p, a.end), enabled: a.enabled ?? true };
    return { affected: [p.id] };
  }),
  command('cycle.toggle', '切换循环', obj({}, { enabled: bool }), (p, a) => {
    requireEdit(p.cycle, 'NOT_FOUND', '请先设置循环范围');
    p.cycle.enabled = a.enabled ?? !p.cycle.enabled;
    return { affected: [p.id] };
  }),
  command('cycle.clear', '清除循环范围', obj({}), (p) => {
    requireEdit(p.cycle, 'NOT_FOUND', '当前没有循环范围');
    delete p.cycle;
    return { affected: [p.id] };
  }),
  command('delay.set', '设置 Delay', obj({ trackId: id, patch: obj({}, delayFields) }), (p, a) => {
    const t = writableTrack(p, a.trackId);
    t.delay = { ...createDefaultDelay(), ...t.delay, ...a.patch };
    return { affected: [t.id] };
  }),
  command('delay.toggle', '切换 Delay', obj({ trackId: id }, { enabled: bool }), (p, a) => {
    const t = writableTrack(p, a.trackId);
    t.delay ??= createDefaultDelay();
    t.delay.enabled = a.enabled ?? !t.delay.enabled;
    return { affected: [t.id] };
  }),
  command('drum.applyPreset', '应用鼓组预设', obj({ trackId: id, presetId: id }), (p, a) => {
    const t = writableTrack(p, a.trackId);
    t.drumPresetId = lookup(p.drumPresets, a.presetId).id;
    return { affected: [t.id] };
  }),
  command('audioClip.move', '移动音频片段', obj({ clipId: id, start: timeInput }, { trackId: id }), (p, a) => {
    const clip = lookup(p.audioClips, a.clipId);
    writableTrack(p, clip.trackId);
    const t = writableTrack(p, a.trackId ?? clip.trackId);
    requireEdit(t.kind === 'audio' && !t.audioGroup, 'VALIDATION_FAILED', '请选择普通音频轨道');
    clip.trackId = t.id;
    clip.start = toTick(p, a.start);
    return { affected: [clip.id] };
  }),
  command(
    'audioClip.trim',
    '裁剪音频片段',
    obj({ clipId: id, offsetSeconds: seconds, durationSeconds: seconds }, { start: timeInput }),
    (p, a) => {
      const clip = lookup(p.audioClips, a.clipId);
      writableTrack(p, clip.trackId);
      const range = { start: a.start === undefined ? clip.start : toTick(p, a.start), offsetSeconds: a.offsetSeconds, durationSeconds: a.durationSeconds };
      Object.assign(clip, audioClipWithRange(clip, range, true));
      return { affected: [clip.id] };
    },
  ),
  command('audioClip.mute', '音频片段静音', obj({ clipId: id, muted: bool }), (p, a) => {
    const clip = lookup(p.audioClips, a.clipId);
    writableTrack(p, clip.trackId);
    clip.muted = a.muted;
    return { affected: [clip.id] };
  }),
  command('audioClip.delete', '删除音频片段', obj({ clipId: id }), (p, a) => {
    const clip = lookup(p.audioClips, a.clipId);
    writableTrack(p, clip.trackId);
    p.audioClips = p.audioClips!.filter((v) => v.id !== clip.id);
    return { removed: [clip.id] };
  }),
  command(
    'track.setMonitor',
    '设置轨道监听音源',
    obj(
      { trackId: id, backend: one('minecraft', 'soundfont', 'inherit') },
      { soundfontId: id, bank: num(0, 16383, true), program: num(0, 127, true) },
    ),
    (p, a) => {
      const { trackId, backend, ...fields } = a,
        t = writableTrack(p, trackId);
      if (backend === 'inherit') delete t.monitor;
      else t.monitor = { backend, ...fields };
      return { affected: [trackId] };
    },
  ),
  command('project.setPreviewBackend', '设置监听音源', obj({ backend: backendName }), (p, a) => {
    p.audio.previewBackend = a.backend;
    return { affected: [p.id] };
  }),
];
