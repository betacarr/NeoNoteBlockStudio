import { expect } from 'vitest';
import { openNbsx, saveNbsx } from '../../src/core/container';
import { createProject, newNote, newTrack } from '../../src/core/project';
import type { Project } from '../../src/core/types';

export function projectFixture() {
  const project = createProject('Track management'); project.ppq = 480;
  project.tracks = Array.from({ length: 5 }, (_, i) => ({ ...newTrack(`Track ${i}`, i, i % 2 ? 'bass' : 'harp'), id: `track-${i}`, volume: .5 + i / 10, pan: (i - 2) / 10, sourceMidiTrack: i + 10 }));
  project.patterns = project.tracks.map((track, i) => ({ id: `pattern-${i}`, name: `Source ${i}`, length: 960,
    notes: [{ ...newNote(120, 60 + i, 720), id: `note-${i}`, velocity: .75, detune: 12.5, pan: -.2, height: .5, ...(i === 2 ? { instrumentId: 'flute' } : {}), midiSource: { onOrder: 3, offOrder: 7, releaseVelocity: 43, offSourceTrack: i + 10 } }],
    midiEvents: [{ id: `event-${i}`, tick: 240, order: 4, sourceTrack: i + 10, event: { deltaTime: 0 as const, type: 'sysEx' as const, data: [126, i, 9, 1, 247] } }] }));
  project.regions = project.tracks.map((track, i) => ({ id: `region-${i}`, trackId: track.id, patternId: `pattern-${i}`, start: i * 240, offset: 60, length: 720, loop: i % 2 === 0 }));
  project.assets = [{ id: 'original-midi', name: 'original.mid', mime: 'audio/midi', data: 'AQIDBA==' }, { id: 'portable', name: 'sample.wav', mime: 'audio/wav', data: 'AQID' }];
  project.instruments = project.instruments.map(instrument => instrument.id === 'flute' ? { ...instrument, assetId: 'portable' } : instrument);
  project.midi = { schema: 1, format: 1, sourceAssetId: 'original-midi', conductor: [{ id: 'text', tick: 0, order: 0, event: { deltaTime: 0, type: 'text', text: 'Keep original source' } }] };
  return project;
}
export const normalized = (project: Project) => { const clone = structuredClone(project); delete (clone as Partial<Project>).modifiedAt; return clone; };
export const roundtrip = (project: Project) => expect(normalized(openNbsx(saveNbsx(project)))).toEqual(normalized(project));
