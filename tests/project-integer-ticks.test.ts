import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { openNbsx, saveNbsx } from '../src/core/container';
import { createProject, flattenNotes, newNote, newTrack, validateProject } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import type { Project, StoredMidiEvent } from '../src/core/types';

const controller: StoredMidiEvent['event'] = { deltaTime: 0, type: 'controller', channel: 1, controllerType: 64, value: 0 };

function legacyProject(): Project {
  const project = createProject();
  const track = { ...newTrack('Audio'), kind: 'audio' as const };
  project.tracks.push(track);
  project.assets = [{ id: 'audio', name: 'sample.wav', mime: 'audio/wav' }, { id: 'midi', name: 'original.mid', mime: 'audio/midi' }];
  project.reference = { assetId: 'audio', startTick: 7.8, gain: .7 };
  project.audioClips = [{ id: 'clip', trackId: track.id, assetId: 'audio', name: 'clip', start: 6.6, offsetSeconds: .125, durationSeconds: 1.025 }];
  project.cycle = { start: 3.25, end: 6.55, enabled: true };
  project.markers = [{ id: 'marker', tick: 23.7, name: 'marker' }];
  project.sections = [{ id: 'section', start: 10.49, length: 1.04, name: 'section' }];
  project.tempos.push({ tick: .3, bpm: 111.7 }, { tick: .1, bpm: 99 });
  project.timeSignatures.push({ tick: 1.75, numerator: 3, denominator: 4 });
  project.midi = { schema: 1, format: 1, sourceAssetId: 'midi', conductor: [{ id: 'conductor', tick: 1.75, order: 1, event: controller }] };
  const [pattern] = project.patterns;
  pattern.length = 12.6;
  pattern.notes = [
    { ...newNote(0, 66), tick: 3.5, duration: .1 },
    { ...newNote(0, 67), tick: 2.2, duration: 0 },
  ];
  pattern.midiEvents = [{ id: 'message', tick: 3.5, order: 4, event: controller }];
  Object.assign(project.regions[0], { start: .8, offset: 2.2, length: 1.5, midiEndExclusive: true });
  return project;
}

describe('integer project ticks', () => {
  it('migrates legacy time fields at the original PPQ and preserves valid clipped onsets', () => {
    const project = legacyProject();
    const archive = zipSync({ 'project.json': strToU8(JSON.stringify(project)), 'assets/midi': new Uint8Array([1, 2, 3]), 'assets/audio': new Uint8Array([4, 5, 6]) });
    const before = archive.slice(), warn = vi.fn();
    expect(() => saveNbsx(project)).toThrow();
    const opened = openNbsx(archive, warn);
    expect(validateProject(opened)).toBe(opened);
    expect(archive).toEqual(before);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'nbsx-integer-ticks' }));
    expect(opened.ppq).toBe(project.ppq);
    expect(opened.tempos.map(event => [event.tick, event.bpm])).toEqual([[0, 120], [0, 99], [0, 111.7]]);
    expect(opened.timeSignatures[1].tick).toBe(2);
    expect(opened.cycle).toEqual({ start: 3, end: 7, enabled: true });
    expect(opened.markers?.[0].tick).toBe(24);
    expect(opened.sections?.[0]).toMatchObject({ start: 10, length: 2 });
    expect(opened.reference).toMatchObject({ startTick: 8, gain: .7 });
    expect(opened.audioClips?.[0]).toMatchObject({ start: 7, offsetSeconds: .125, durationSeconds: 1.025 });
    expect(opened.midi?.conductor[0]).toMatchObject({ tick: 2, order: 1, event: controller });
    expect(opened.patterns[0]).toMatchObject({ length: 13, midiEvents: [{ tick: 4, order: 4, event: controller }] });
    expect(opened.regions[0]).toMatchObject({ start: 1, length: 3, offset: 2, midiEndExclusive: true });
    expect(flattenNotes(opened).map(note => [note.absoluteTick, note.duration])).toEqual([[1, 0], [3, 1]]);
    expect(opened.assets[1].data).toBe('AQID');
    const laterWarning = vi.fn();
    const saved = openNbsx(saveNbsx(opened), laterWarning);
    expect({ ...saved, modifiedAt: opened.modifiedAt }).toEqual(opened);
    expect(laterWarning).not.toHaveBeenCalled();
  });

  it('keeps loop phase at a late source offset when the fractional period changes', () => {
    const project = createProject();
    project.patterns[0].length = 10.4;
    project.patterns[0].notes = [newNote(3, 66)];
    Object.assign(project.regions[0], { offset: 10402, length: 4, loop: true });
    const archive = zipSync({ 'project.json': strToU8(JSON.stringify(project)) });
    const opened = openNbsx(archive);
    expect(opened.patterns[0].length).toBe(10);
    expect(opened.regions[0].offset).toBe(10002);
    expect(flattenNotes(opened).map(note => note.absoluteTick)).toEqual([1]);
  });

  it('commits normalized snapshots with integer-only undo and redo history', () => {
    const session = new ProjectSession(createProject());
    const note = { ...newNote(0, 66), tick: 10.49, duration: 1.04 };
    const previous = session.project;
    const result = session.transact({ origin: 'user', label: 'edit' }, draft => {
      draft.patterns[0].notes.push(note);
      draft.patterns[0].length = 500.5;
      Object.assign(draft.regions[0], { start: 30.5, length: 100.9, offset: 5.1 });
    });
    expect(validateProject(result)).toBe(result);
    expect(result.patterns[0].notes[0]).toMatchObject({ tick: 10, duration: 2 });
    expect(result.patterns[0].length).toBe(501);
    expect(result.regions[0]).toMatchObject({ start: 31, length: 100, offset: 5 });
    expect(note).toMatchObject({ tick: 10.49, duration: 1.04 });
    expect(session.undo()?.project).toBe(previous);
    expect(session.redo()?.project).toBe(result);
  });

  it('rejects an out-of-range time before rounding and leaves history untouched', () => {
    const session = new ProjectSession(createProject());
    const previous = session.project;
    expect(() => session.transact({ origin: 'user', label: 'edit' }, draft => {
      draft.regions[0].start = -.1;
    })).toThrow(/tick/);
    expect(session.project).toBe(previous);
    expect(session.undo()).toBeUndefined();
  });
});
