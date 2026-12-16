import { renderNoteEvents } from '../../core/project';
import type { FlatNote, Project, Track, BackendId } from '../../core/types';
export interface VoiceRequest {
  context: BaseAudioContext;
  project: Project;
  note: FlatNote;
  when: number;
  sources?: Set<AudioBufferSourceNode>;
  live?: boolean;
  offset?: number;
}
export interface InstrumentBackend {
  id: BackendId;
  prepare(project: Project): Promise<void>;
  schedule(voice: VoiceRequest): void;
}
// Live track faders need muted tracks in the queue for instantaneous unmute.
// A muted region, unlike a fader, must not enqueue any notes or echoes.
export function monitorNoteEvents(p: Project, includeMuted = false) {
  if (!p.tracks.some((t) => t.drumPresetId && monitorBackend(p, t) === 'soundfont'))
    return renderNoteEvents(p, includeMuted, false);
  const tracks = p.tracks.map((t) =>
    t.drumPresetId && monitorBackend(p, t) === 'soundfont' ? { ...t, drumPresetId: undefined } : t,
  );
  return renderNoteEvents({ ...p, tracks }, includeMuted, false);
}
export const monitorBackend = (p: Project, t?: Track) => t?.monitor?.backend ?? p.audio.previewBackend ?? 'minecraft';
