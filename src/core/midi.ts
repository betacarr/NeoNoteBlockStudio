import { Midi, type MidiJSON, type TrackJSON } from '@tonejs/midi';
import { flattenNotes, hasMutedNotes } from './project';
import { encodeMidiText } from './midi-text';
import { exportArchivedMidi, exportDrumMidi } from './midi-export';
import type { Diagnostic, Project } from './types';
export { importMidi } from './midi-import';
export { decodeMidiText } from './midi-text';
export { originalMidi } from './midi-export';

export function exportMidi(project: Project): { bytes: Uint8Array; diagnostics: Diagnostic[] } {
  const result = encodeMidi(project);
  if (hasMutedNotes(project)) result.diagnostics.push({
    severity: 'warning', code: 'midi-muted-notes',
    message: '标准 MIDI 保留静音音符的原力度，不保存音符静音状态。请使用 NBSX 保留静音或导出 WAV 获取试听混音。',
  });
  if (project.regions.some(region => region.muted)) result.diagnostics.push({
    severity: 'warning', code: 'midi-muted-regions',
    message: '标准 MIDI 保留已静音片段中的音符，不保存片段静音状态。请使用 NBSX 保留编排或导出 WAV 获取试听混音。',
  });
  return result;
}
function encodeMidi(project: Project): { bytes: Uint8Array; diagnostics: Diagnostic[] } {
  if (!Number.isInteger(project.ppq) || project.ppq < 1 || project.ppq > 0x7fff) throw new Error('MIDI 时间分辨率无效。');
  if (project.tracks.some(track => track.drumPresetId)) return exportDrumMidi(project, encodeMidi);
  const legacy = project.provenance?.kind === 'midi' && project.provenance.metadata.midi as MidiJSON | undefined;
  if (!legacy || project.midi) return exportArchivedMidi(project);
  // Compatibility for pre-archive NBSX files. Their source JSON never contained
  // SysEx/pressure/etc.; keep the metadata that was actually saved, without
  // claiming to reconstruct information that an earlier importer discarded.
  const midi = new Midi();
  midi.header.fromJSON({ name: encodeMidiText(project.name), ppq: project.ppq,
    tempos: project.tempos.map(t => ({ ticks: Math.round(t.tick), bpm: t.bpm })),
    timeSignatures: project.timeSignatures.map(t => ({ ticks: Math.round(t.tick), timeSignature: [t.numerator, t.denominator] })),
    keySignatures: legacy.header.keySignatures ?? [], meta: [...legacy.header.meta ?? [], ...[...project.markers ?? [], ...(project.sections ?? []).map(s=>({tick:s.start,name:s.name}))].map(m=>({type:'marker',ticks:Math.round(m.tick),text:encodeMidiText(m.name)}))] });
  const notes = flattenNotes(project, true);
  for (const source of project.tracks) {
    const track = midi.addTrack();
    const metadata: TrackJSON | undefined = source.sourceMidiTrack === undefined ? undefined : legacy.tracks[source.sourceMidiTrack];
    if (metadata) {
      track.fromJSON({ ...structuredClone(metadata), notes: [] });
      for (const bend of metadata.pitchBends ?? []) track.addPitchBend({ ticks: bend.ticks, value: bend.value });
    }
    track.name = encodeMidiText(source.name); track.channel = source.midiChannel ?? (midi.tracks.length - 1) % 16;
    if (!metadata) track.instrument.number = project.instruments.find(i => i.id === source.instrumentId)?.gmProgram ?? 0;
    for (const note of notes.filter(n => n.trackId === source.id)) track.addNote({ ticks: Math.round(note.absoluteTick), durationTicks: Math.max(1, Math.round(note.duration)), midi: note.midi, velocity: note.velocity });
    track.endOfTrackTicks = project.regions.reduce((end, region) => region.trackId === source.id ? Math.max(end, region.start + region.length) : end, track.durationTicks);
  }
  const diagnostics: Diagnostic[] = [{ severity: 'info', code: 'midi-legacy-source', message: '此旧版工程只包含当时保存的 MIDI 来源信息。重新导入原始 MIDI 可保留更多消息，并让表情消息随片段编辑。' }];
  if (notes.some(n => n.detune !== 0 || n.pan !== 0 || n.height !== 0 || n.instrumentId)) diagnostics.push({ severity: 'warning', code: 'midi-note-properties', message: '标准 MIDI 导出保留音符、力度、时值与轨道信息；单音符空间位置、独立音色和微调音高保留在 NBSX 母版中。' });
  if(project.sections?.length||project.markers?.some(m=>m.color)||project.regions.some(r=>r.name || r.color))diagnostics.push({severity:'info',code:'midi-arrangement',message:'区段起点以 MIDI Marker 导出。区段范围、颜色和片段名称保留在 NBSX 中。'});
  return { bytes: midi.toArray(), diagnostics };
}
