import { audioClipEnd, validateAudioClips } from './audio-clips';
import { validateChordTrack, validateMidiRegionChords } from './chord-track';
import { INSTRUMENTS, TRACK_COLORS, noteBlockMidiRange } from './instruments';
import type { Diagnostic, FlatNote, Note, Pattern, Project, Region, Track } from './types';
import { broadcastForProject, withinBroadcastRange } from '../audio/delivery';
import { audioProfile } from '../audio/profiles';
import { cloneMidiEvent, validStoredMidiMessage } from './midi-events';
import { createMeterMap } from './meter';
import { expandDelayEvents, validateDelayEffect } from './delay';
import { expansionError, loopNoteCycles } from './expansion';
import { expandDrumMappings, validateDrumMappings } from './drum-mapping';
import { validateAudioWorkspace } from './audio-assist';
import { isTickInRange, roundTick, roundTickSpan } from './project-time';

export const uid = (): string => crypto.randomUUID();
export const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));
export const newNote = (tick: number, midi: number, duration = 240): Note => ({ id: uid(), tick: roundTick(tick), midi, duration: roundTickSpan(tick, duration), velocity: 0.8, pan: 0, detune: 0, height: 0 });
export const newTrack = (name: string, index = 0, instrumentId = 'harp'): Track => ({
  id: uid(), name, color: TRACK_COLORS[index % TRACK_COLORS.length], instrumentId,
  volume: 1, pan: 0, muted: false, solo: false, locked: false,
});
export function createProject(name = '未命名工程'): Project {
  const now = new Date().toISOString();
  const track = newTrack(INSTRUMENTS.find(instrument => instrument.id === 'harp')!.name);
  const pattern: Pattern = { id: uid(), name: '片段 01', length: 3840, notes: [] };
  return {
    format: 'nbsx', version: 2, id: uid(), name, author: '', description: '', createdAt: now, modifiedAt: now,
    ppq: 960, tempos: [{ tick: 0, bpm: 120 }], timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    tracks: [track], patterns: [pattern], regions: [{ id: uid(), trackId: track.id, patternId: pattern.id, start: 0, length: pattern.length, offset: 0, loop: false }],
    instruments: structuredClone(INSTRUMENTS), assets: [],
    audio: { profileId: 'java-1.16.5', sampleRate: 48000, masterGain: 0.7, directional: false, mode: 'vanilla' },
  };
}
export function createDemo(): Project {
  const p = createProject('欢乐颂 · 示例');
  p.author = 'Ludwig van Beethoven';
  p.description = '《第九交响曲》Op.125 第四乐章主题（1824）· 参考 Schott 1826 年总谱 · NeoNBS 简化音符盒编配；曲谱来源见 docs/bundled-demo.md';
  p.tempos[0].bpm = 108;
  p.tracks = []; p.patterns = []; p.regions = [];
  // The opening two vocal phrases, entered from the 1826 score (pp. 113–114).
  // Keep the whole melody in D4–A4; never fold individual notes into an octave.
  const phrase = [66, 66, 67, 69, 69, 67, 66, 64, 62, 62, 64, 66];
  const melody = [...phrase, 66, 64, 64, ...phrase, 64, 62, 62];
  const rhythm = [...Array(12).fill(1), 1.5, 0.5, 2] as number[];
  let beat = 0;
  const melodyNotes = melody.map((midi, index) => {
    const duration = rhythm[index % rhythm.length] * p.ppq, tick = beat * p.ppq;
    beat += rhythm[index % rhythm.length];
    return { ...newNote(tick, midi, duration), velocity: tick % 3840 === 0 ? 0.83 : 0.78 };
  });
  const bass = [62, 57, 62, 57, 62, 57, 57, 57, 62, 57, 62, 57, 62, 57, 57, 62];
  const voices = [
    { name: '主题 · 竖琴', instrument: 'harp', notes: melodyNotes },
    { name: '低音 · 根音与属音', instrument: 'bass', notes: bass.map((midi, index) => ({ ...newNote(index * 1920, midi, 1920), velocity: index % 2 === 0 ? 0.52 : 0.46 })) },
    { name: '钟声 · 乐句点缀', instrument: 'bell', notes: [0, 12, 16, 28].map((beat, index) => ({ ...newNote(beat * p.ppq, [66, 64, 66, 62][index], 960), velocity: 0.3 })) },
  ];
  voices.forEach((voice, i) => {
    const track = newTrack(voice.name, i, voice.instrument); track.pan = i === 2 ? 0.12 : 0;
    const pattern = { id: uid(), name: voice.name, length: 30720, notes: voice.notes };
    p.tracks.push(track); p.patterns.push(pattern);
    p.regions.push({ id: uid(), trackId: track.id, patternId: pattern.id, start: 0, length: pattern.length, offset: 0, loop: false });
  });
  return p;
}
/** Keep export messages tied to used patterns, not orphaned former sources. */
export function hasMutedNotes(project:Project) {
  const used=new Set(project.regions.map(r=>r.patternId));
  return project.patterns.some(p=>used.has(p.id) && p.notes.some(n=>n.muted));
}

export function flattenNotes(project: Project, includeMuted = false, includeMutedEdits = includeMuted): FlatNote[] {
  const error = expansionError(project, includeMuted); if (error) throw new Error(error);
  const output: FlatNote[] = [];
  const solo = project.tracks.some(t => t.solo);
  const patterns = new Map(project.patterns.map(p => [p.id, p]));
  const tracks = new Map(project.tracks.map(t => [t.id, t]));
  const order = new Map(project.regions.map((region, index) => [region.id, { region, index, period: Math.max(1, patterns.get(region.patternId)?.length ?? 1) }]));
  for (const region of project.regions) {
    const track = tracks.get(region.trackId), pattern = patterns.get(region.patternId);
    if (!track || !pattern || ((!includeMuted || !includeMutedEdits) && region.muted) || (!includeMuted && (track.muted || (solo && !track.solo)))) continue;
    const period = Math.max(1, pattern.length);
    for (const note of pattern.notes) {
      if ((!includeMuted || !includeMutedEdits) && note.muted) continue;
      const { first, last } = region.loop ? loopNoteCycles(note.tick, period, region.offset, region.length) : { first: 0, last: 0 };
      for (let cycle = first; cycle <= last; cycle++) {
        const local = note.tick + cycle * period - region.offset;
        if (local < 0 || local >= region.length) continue;
        output.push({ ...note, trackId: track.id, regionId: region.id, patternId: pattern.id,
          absoluteTick: region.start + local, gain: note.velocity * track.volume,
          effectivePan: clamp(note.pan + track.pan, -1, 1), effectiveInstrument: note.instrumentId ?? track.instrumentId });
        if (output.length > 2000000) throw new Error('展开后的音符超过 200 万个，请缩短循环范围。');
      }
    }
  }
  // Keep the former region -> cycle -> source order for coincident unisons.
  const cycleOf = (note: FlatNote, value: { region: Region; period: number }) => value.region.loop ? Math.round((note.absoluteTick - value.region.start + value.region.offset - note.tick) / value.period) : 0;
  return output.sort((a, b) => {
    const timePitch = a.absoluteTick - b.absoluteTick || a.midi - b.midi; if (timePitch) return timePitch;
    const left = order.get(a.regionId)!, right = order.get(b.regionId)!;
    return left.index - right.index || cycleOf(a, left) - cycleOf(b, right);
  });
}
export function projectEnd(project: Project): number {
  return Math.max(project.regions.reduce((end, region) => Math.max(end, region.start + region.length), 0), ...(project.audioClips ?? []).map(clip => audioClipEnd(project, clip))) || createMeterMap(project).at(0).barEnd;
}
export function renderNoteEvents(project: Project, includeMuted = false, includeMutedEdits = includeMuted) {
  const mapping = expandDrumMappings(project, flattenNotes(project, includeMuted, includeMutedEdits));
  const plan = expandDelayEvents(project, mapping.notes);
  return { ...plan, diagnostics: [...mapping.diagnostics, ...plan.diagnostics] };
}
export function duplicateRegion(project: Project, regionId: string, freshId = uid): Region | undefined {
  const region = project.regions.find(r => r.id === regionId);
  const pattern = project.patterns.find(p => p.id === region?.patternId);
  if (!region || !pattern) return;
  const clone = { ...pattern, id: freshId(), name: `${pattern.name} 副本`, notes: pattern.notes.map(n => ({ ...n, id: freshId(), ...(n.midiSource ? { midiSource: { ...n.midiSource } } : {}) })),
    ...(pattern.midiEvents ? { midiEvents: pattern.midiEvents.map(event => ({ ...event, id: freshId(), event: cloneMidiEvent(event.event) })) } : {}) };
  project.patterns.push(clone);
  const copy = { ...region, id: freshId(), patternId: clone.id, start: region.start + region.length,
    ...(region.chords ? { chords: region.chords.map(chord => ({ ...chord })) } : {}) };
  project.regions.push(copy); return copy;
}
export function validateProject(value: unknown): Project {
  return validateProjectSchema(value, false);
}

/** The container reader validates historical fractional tick fields before migrating them. */
export function validateLegacyProject(value: unknown): Project {
  return validateProjectSchema(value, true);
}

function validateProjectSchema(value: unknown, allowFractionalTicks: boolean): Project {
  if (!value || typeof value !== 'object') throw new Error('工程内容不是有效对象。');
  const p = value as Project;
  if (p.format !== 'nbsx' || p.version !== 2) throw new Error('不支持的 NBSX 工程版本。');
  const finite = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  const tick = (value: unknown, min = 0, max = 1e12) => isTickInRange(value, min, max) && (allowFractionalTicks || Number.isInteger(value));
  if (!finite(p.ppq, 1, 32767) || !Number.isInteger(p.ppq)) throw new Error('工程时间分辨率无效。');
  for (const field of ['tracks', 'patterns', 'regions', 'tempos', 'timeSignatures', 'instruments', 'assets'] as const) if (!Array.isArray(p[field])) throw new Error(`工程缺少 ${field}。`);
  if (p.tracks.length > 10000 || p.patterns.length > 100000 || p.regions.length > 100000) throw new Error('工程对象数量超过安全上限。');
  const ids = new Set<string>();
  const addId = (id: unknown) => { if (typeof id !== 'string' || !id || ids.has(id)) throw new Error('工程含有缺失或重复的对象 ID。'); ids.add(id); };
  addId(p.id);
  if (!p.tempos.length || !p.tempos.some(t => t.tick === 0)) throw new Error('工程缺少起始速度。');
  for (const tempo of p.tempos) if (!tick(tempo.tick) || !finite(tempo.bpm, 0.01, 10000)) throw new Error('工程速度事件无效。');
  for (const ts of p.timeSignatures) if (!tick(ts.tick) || !Number.isInteger(ts.numerator) || !finite(ts.numerator, 1, 255) || !finite(ts.denominator, 1, 32768) || Math.log2(ts.denominator) % 1 !== 0 || (ts.metronome !== undefined && (!Number.isInteger(ts.metronome) || !finite(ts.metronome, 0, 255))) || (ts.thirtyseconds !== undefined && (!Number.isInteger(ts.thirtyseconds) || !finite(ts.thirtyseconds, 0, 255)))) throw new Error('工程拍号无效。');
  if (p.cycle !== undefined && (!p.cycle || !tick(p.cycle.start, 0, 1e12 - 1) || !tick(p.cycle.end, 1) || p.cycle.end - p.cycle.start < 1 || typeof p.cycle.enabled !== 'boolean')) throw new Error('工程循环范围无效。');
  if (p.markers !== undefined && (!Array.isArray(p.markers) || p.markers.length > 100000) || p.sections !== undefined && (!Array.isArray(p.sections) || p.sections.length > 100000)) throw new Error('曲式对象数量无效。');
  for (const item of [...p.markers ?? [], ...p.sections ?? []]) {
    addId(item.id);
    if (typeof item.name !== 'string' || !item.name.trim() || item.color !== undefined && typeof item.color !== 'string') throw new Error('曲式名称或颜色无效。');
  }
  for (const m of p.markers ?? []) if (!tick(m.tick)) throw new Error('标记位置无效。');
  for (const s of p.sections ?? []) if (!tick(s.start) || !tick(s.length, 1, 1e12 - s.start) || s.kind !== undefined && !['intro','verse','chorus','bridge','outro','custom'].includes(s.kind)) throw new Error('区段范围或类型无效。');
  const backend = (v:unknown) => v === 'minecraft' || v === 'soundfont';
  if (p.audio?.previewBackend !== undefined && !backend(p.audio.previewBackend)) throw new Error('监听音源无效。');
  for (const t of p.tracks) if(t.sourceProgram!==undefined && (!Number.isInteger(t.sourceProgram)||!finite(t.sourceProgram,0,127))) throw new Error('GM 来源音色无效。');
  for (const {monitor} of p.tracks) if (monitor !== undefined && (!monitor || !backend(monitor.backend) || monitor.program!==undefined && (!Number.isInteger(monitor.program)||!finite(monitor.program,0,127)) || monitor.bank!==undefined && (!Number.isInteger(monitor.bank)||!finite(monitor.bank,0,16383)) || monitor.soundfontId!==undefined && typeof monitor.soundfontId!=='string')) throw new Error('轨道监听设置无效。');
  const instrumentIds = new Set<string>(), trackIds = new Set<string>(), patternIds = new Set<string>();
  for (const ins of p.instruments) { addId(ins.id); instrumentIds.add(ins.id); if (!finite(ins.rootMidi, 0, 127)) throw new Error('乐器基准音高无效。'); }
  if (p.arrangementTrackGroups !== undefined && (!Array.isArray(p.arrangementTrackGroups) || p.arrangementTrackGroups.length > p.tracks.length + 1000 ||
      p.arrangementTrackGroups.some(group => !group || typeof group.id !== 'string' || !group.id || typeof group.name !== 'string' || typeof group.collapsed !== 'boolean' ||
       !Array.isArray(group.trackIds) || group.trackIds.some(id => typeof id !== 'string')))) throw new Error('轨道分组数据无效。');
  for (const track of p.tracks) { addId(track.id); trackIds.add(track.id); if (track.kind!==undefined&&!['notes','audio'].includes(track.kind) || track.audioGroup!==undefined&&(track.kind!=='audio'||typeof track.audioGroup.sourceClipId!=='string'||typeof track.audioGroup.collapsed!=='boolean') || !instrumentIds.has(track.instrumentId) || !finite(track.volume, 0, 4) || !finite(track.pan, -1, 1) || (track.midiChannel !== undefined && (!Number.isInteger(track.midiChannel) || !finite(track.midiChannel, 0, 15))) || (track.sourceMidiTrack !== undefined && (!Number.isInteger(track.sourceMidiTrack) || !finite(track.sourceMidiTrack, 0, 65535)))) throw new Error('轨道参数无效。'); if (track.delay !== undefined && !validateDelayEffect(track.delay)) throw new Error('轨道 Delay 参数无效。'); }
  let totalMidiEvents = 0;
  const validateMidiEvents = (events: import('./types').StoredMidiEvent[]) => {
    if (!Array.isArray(events) || (totalMidiEvents += events.length) > 2000000) throw new Error('MIDI 消息数量过多。');
    for (const event of events) { addId(event.id); if (!tick(event.tick) || !Number.isInteger(event.order) || !finite(event.order, 0, 1e12) || (event.sourceTrack !== undefined && (!Number.isInteger(event.sourceTrack) || !finite(event.sourceTrack, 0, 65535))) || !validStoredMidiMessage(event.event)) throw new Error('工程包含无效 MIDI 消息。'); }
  };
  let totalNotes = 0;
  for (const pattern of p.patterns) {
    addId(pattern.id);
    patternIds.add(pattern.id);
    if (!Array.isArray(pattern.notes) || !tick(pattern.length, 1) || (totalNotes += pattern.notes.length) > 2000000) throw new Error('片段内容无效或音符过多。');
    if (pattern.midiEvents !== undefined) validateMidiEvents(pattern.midiEvents);
    for (const note of pattern.notes) {
      addId(note.id);
      if (note.muted !== undefined && typeof note.muted !== 'boolean') throw new Error('音符静音状态无效。');
      if (!tick(note.tick) || !tick(note.duration) || !finite(note.midi, 0, 127) || !Number.isInteger(note.midi) || !finite(note.velocity, 0, 1) || !finite(note.pan, -1, 1) || !finite(note.detune, -32768, 32767) || !finite(note.height, -64, 64) || (note.instrumentId && !instrumentIds.has(note.instrumentId))) throw new Error('工程包含无效音符参数。');
      if(note.sourceProgram!==undefined && (!Number.isInteger(note.sourceProgram)||!finite(note.sourceProgram,0,127)))throw new Error('音符来源程序号无效。');
      if (note.midiSource && (![note.midiSource.onOrder, note.midiSource.offOrder, note.midiSource.releaseVelocity].every(Number.isInteger) || !finite(note.midiSource.onOrder, 0, 1e12) || !finite(note.midiSource.offOrder, 0, 1e12) || !finite(note.midiSource.releaseVelocity, 0, 127) || (note.midiSource.offSourceTrack !== undefined && (!Number.isInteger(note.midiSource.offSourceTrack) || !finite(note.midiSource.offSourceTrack, 0, 65535))))) throw new Error('音符 MIDI 来源信息无效。');
    }
  }
  for (const asset of p.assets) { addId(asset.id); if (!/^[\w-]+$/.test(asset.id) || typeof asset.name !== 'string' || typeof asset.mime !== 'string') throw new Error('资源信息无效。'); }
  if (p.midi) { if (p.midi.schema !== 1 || ![0, 1].includes(p.midi.format) || !p.assets.some(asset => asset.id === p.midi?.sourceAssetId && asset.mime === 'audio/midi') || (p.midi.sourceTrackNames !== undefined && (!Array.isArray(p.midi.sourceTrackNames) || p.midi.sourceTrackNames.length > 10000 || !p.midi.sourceTrackNames.every(name => typeof name === 'string')))) throw new Error('MIDI 原始文件引用无效。'); validateMidiEvents(p.midi.conductor); }
  if (p.provenance?.kind === 'flp' && (typeof p.provenance.metadata?.sourceAssetId !== 'string' || !p.assets.some(asset => asset.id === p.provenance!.metadata.sourceAssetId && asset.mime === 'application/x-fl-studio-project'))) throw new Error('FLP 原始文件引用无效。');
  for (const region of p.regions) {
    addId(region.id);
    if (region.muted !== undefined && typeof region.muted !== 'boolean') throw new Error('片段静音状态无效。');
    if (region.name!==undefined && typeof region.name!=='string' || region.color!==undefined && typeof region.color!=='string') throw new Error('片段名称无效。');
    if (!trackIds.has(region.trackId) || !patternIds.has(region.patternId) || !tick(region.start) || !tick(region.length, 1) || !tick(region.offset) || region.midiEndExclusive !== undefined && typeof region.midiEndExclusive !== 'boolean') throw new Error('片段引用或范围无效。');
    validateMidiRegionChords(region, allowFractionalTicks);
  }
  if (!p.audio || !finite(p.audio.masterGain, 0, 2) || ![22050, 44100, 48000, 96000].includes(p.audio.sampleRate) || !['vanilla', 'studio'].includes(p.audio.mode)) throw new Error('声音设置无效。');
  if (typeof p.name !== 'string' || typeof p.id !== 'string') throw new Error('工程名称或标识无效。');
  validateAudioClips(p,ids);
  validateChordTrack(p.chordTrack, allowFractionalTicks);
  for (const clip of p.audioClips ?? []) if (!tick(clip.start)) throw new Error('音频片段位置无效。');
  if (p.reference !== undefined && (!p.reference || !tick(p.reference.startTick))) throw new Error('参考音频位置无效。');
  for(const clip of p.audioClips??[])if(clip.analysis)validateAudioWorkspace(clip.analysis,p.assets);
  validateDrumMappings(p,ids);
  if (p.audioWorkspace !== undefined) validateAudioWorkspace(p.audioWorkspace, p.assets);
  return p;
}
export function projectDiagnostics(project: Project): Diagnostic[] {
  let dryNotes: FlatNote[];
  try { dryNotes = flattenNotes(project); }
  catch (error) { return [{ severity: 'error', code: 'note-expansion-limit', message: error instanceof Error ? error.message : '音符展开超限，请缩短片段范围后重试。' }]; }
  let notes = dryNotes, expanded = false;
  const warnings: Diagnostic[] = project.audioClips?.length ? [{severity:'warning',code:'audio-clips-export',message:'音频片段可保存到 NBSX 和实时 WAV；NBS／MIDI 仅导出音符，不能保存音频。'}] : [];
  try {
    const mapping = expandDrumMappings(project, dryNotes);
    const plan = expandDelayEvents(project, mapping.notes);
    warnings.push(...mapping.diagnostics);
    notes = plan.notes; expanded = true; warnings.push(...plan.diagnostics);
  } catch (error) {
    warnings.push({ severity: 'error', code: 'delay-event-limit', message: error instanceof Error ? error.message : 'Delay 事件无法完整展开，请调整效果参数。' });
  }
  const broadcast = broadcastForProject(project);
  const unheard = notes.filter(note => !withinBroadcastRange(note.effectivePan * 2, note.height, -2, broadcast)).length;
  if (unheard) warnings.push({ severity: 'warning', code: 'world-delivery-range', message: `${unheard} 个音符超出该版本对站立听音位置的声音发送范围，游戏预览会静音；完整试听模式可保留声音。` });
  // Inspect the emitted events: mapping and echo expansion can change both the
  // backing instrument and count. NBS stores an unbent raw key independently.
  const ranges = new Map(project.instruments.map(i => [i.id, noteBlockMidiRange(i.rootMidi)]));
  const grouped = new Map<number, number>();
  let outOfRange = 0, clipped = 0, missing = false;
  for (const n of notes) {
    const range = ranges.get(n.effectiveInstrument), pitch = n.midi + n.detune / 100;
    if (!range) missing = true;
    else if (pitch < range.min || pitch > range.max) outOfRange++;
    if (n.midi < 21 || n.midi > 108) clipped++;
    grouped.set(n.absoluteTick, (grouped.get(n.absoluteTick) ?? 0) + 1);
  }
  if (expanded && outOfRange) warnings.push({ severity: 'warning', code: 'pitch-range', message: `${outOfRange} 个音符超出原版音符盒音域（按各乐器工程根音 ±12 半音，含微调）。已计入鼓组映射及回声。` });
  if (expanded && clipped) warnings.push({ severity: 'warning', code: 'nbs-key-range', message: `${clipped} 个音符超出 NBS 的 88 键范围（MIDI 21–108）。导出 NBS 时会截到边界，微调不会改变键号。` });
  let largestChord = 0; for (const count of grouped.values()) largestChord = Math.max(largestChord, count);
  if (largestChord > audioProfile(project.audio.profileId).voiceWarning) warnings.push({ severity: 'warning', code: 'voice-pressure', message: `单时刻最多 ${largestChord} 个音符，目标版本可能出现声音压力；编辑器继续完整试听。` });
  if (missing) warnings.push({ severity: 'error', code: 'missing-instrument', message: '工程存在缺失乐器。' });
  return warnings;
}
