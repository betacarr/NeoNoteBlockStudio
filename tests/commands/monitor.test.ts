import { expect, it } from 'vitest';
import { importMidi } from '../../src/core/midi';
import { exportNbs } from '../../src/core/nbs';
import { openNbsx, saveNbsx } from '../../src/core/container';
import { renderNoteEvents } from '../../src/core/project';
import { monitorNoteEvents } from '../../src/audio/backends/instrument';
import { monitorPreset } from '../../src/audio/backends/soundfont';
import { programChangeFixture, smf, midiEnd } from '../fixtures/midi';

it('preserves note-on programs across a patch change, an NBSX round trip and a monitor override', () => {
  const p = importMidi(programChangeFixture(), 'GM.mid').project,
    baseline = exportNbs(p).bytes;
  p.audio.previewBackend = 'soundfont';
  const reopened = openNbsx(saveNbsx(p)),
    track = reopened.tracks[0],
    notes = monitorNoteEvents(reopened).notes;
  expect(notes.map((n) => monitorPreset(reopened, track, n).program)).toEqual([73, 24]);
  track.monitor = { backend: 'soundfont', bank: 0, program: 12 };
  expect(monitorPreset(reopened, track, notes[1])).toEqual({ bank: 0, program: 12 });
  expect(exportNbs(reopened).bytes).toEqual(baseline);
});
it('recovers original note-on programs from older v2 files across MIDI tracks and ports', () => {
  const p = importMidi(smf([
    [0, 0xff, 0x21, 1, 1, 0, 0xc0, 73, 24, 0xc0, 24, ...midiEnd],
    [0, 0xc0, 11, ...midiEnd],
    [0, 0xff, 0x21, 1, 1, 0, 0x90, 60, 100, 12, 0x80, 60, 0, 12, 0x90, 64, 100, 12, 0x80, 64, 0, ...midiEnd],
  ], 1), 'legacy.mid').project;
  for (const track of p.tracks) delete track.sourceProgram;
  for (const pattern of p.patterns) for (const n of pattern.notes) delete n.sourceProgram;
  const reopened = openNbsx(saveNbsx(p));
  const notes = monitorNoteEvents(reopened).notes;
  expect(notes.map(n => monitorPreset(reopened, reopened.tracks.find(t => t.id === n.trackId)!, n).program)).toEqual([73, 24]);
});

it('uses GM percussion keys on channel 10 while exporting the Minecraft drum mapping', () => {
  const p = importMidi(smf([[0, 0x99, 38, 100, 60, 0x89, 38, 0, ...midiEnd]], 0), 'drums.mid').project,
    t = p.tracks[0];
  p.drumPresets = [
    {
      id: 'kit',
      name: 'kit',
      mappings: [
        {
          id: 'mapping',
          trigger: 38,
          notes: [{ id: 'hit', instrumentId: 'harp', midi: 66, offsetBeats: 0, durationBeats: 0.25, velocity: 0.75 }],
        },
      ],
    },
  ];
  t.drumPresetId = 'kit';
  const baseline = exportNbs(p).bytes;
  t.monitor = { backend: 'soundfont' };
  const [n] = monitorNoteEvents(p).notes;
  expect(n.midi).toBe(38);
  expect(monitorPreset(p, t, n)).toEqual({ bank: 128, program: 0 });
  expect(renderNoteEvents(p).notes[0].midi).toBe(66);
  expect(exportNbs(p).bytes).toEqual(baseline);
});
