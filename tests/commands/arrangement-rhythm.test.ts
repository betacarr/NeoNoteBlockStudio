import { describe, expect, it } from 'vitest';
import { createProject, newNote } from '../../src/core/project';
import { query } from '../../src/core/query/snapshot';
import { ProjectSession } from '../../src/core/session/session';
import { createMeterMap } from '../../src/core/meter';
import { createTempoMap } from '../../src/core/time';

const opts = (s: ProjectSession) => ({ origin: 'agent' as const, sessionId: s.sessionId, baseRevision: s.revision });
function occurrences(s: ProjectSession, range?: { start: number; end: number }) {
  const page = query(s, 'query.notes', range ? { range } : {}) as {
    items: { local: { tick: number }; absolute: { tick: number }; duration: { tick: number } }[];
  };
  return page.items.map(n => [n.local.tick, n.absolute.tick, n.duration.tick]);
}

describe('agent timeline edits keep musical onsets and durations', () => {
  it.each([96, 97, 480, 960])('places chords, dotted notes and triplets after a 5/8 pickup at PPQ %i', ppq => {
    const p = createProject(), pattern = p.patterns[0], region = p.regions[0];
    p.ppq = ppq;
    p.timeSignatures = [{ tick: 0, numerator: 5, denominator: 8 }];
    pattern.length = 6 * ppq;
    // The first eighth note of the source is trimmed. The region begins at bar 2.
    Object.assign(region, { start: Math.round(2.5 * ppq), offset: Math.round(0.5 * ppq), length: 3 * ppq });
    const s = new ProjectSession(p);
    const args = { patternId: pattern.id, notes: [
      { tick: '1:2:0', duration: { beats: 0.75 }, midi: 60 },
      { tick: { beats: 0.5 }, duration: { beats: 0.25 }, midi: 64 },
      ...[0, 1, 2].map(i => ({ tick: { beats: 1 + i / 3 }, duration: { beats: 1 / 3 }, midi: 67 })),
      { tick: '2:1:0', duration: { beats: 0.5 }, midi: 69 },
    ] };
    s.execute('note.add', args, opts(s));
    const localOnsets = [Math.round(0.5 * ppq), 0.5 * ppq, ppq, 4 * ppq / 3, 5 * ppq / 3, Math.round(2.5 * ppq)];
    const beatLengths = [0.75, 0.25, 1 / 3, 1 / 3, 1 / 3, 0.5];
    const played = occurrences(s);
    expect(played).toEqual(localOnsets.map((onset, i) => [
      Math.round(onset),
      region.start - region.offset + Math.round(onset),
      Math.round(onset + beatLengths[i] * ppq) - Math.round(onset),
    ]));
    for (const i of [2, 3]) expect(played[i][1] + played[i][2]).toBe(played[i + 1][1]);
    expect(played[4][1] + played[4][2]).toBe(region.start - region.offset + 2 * ppq);
  });

  it('uses the updated effective tempo and meter for later commands in the same transaction', () => {
    const p = createProject();
    p.ppq = 480;
    p.tempos = [{ tick: 0, bpm: 120 }, { tick: 960, bpm: 90 }, { tick: 960, bpm: 60 }];
    p.timeSignatures = [{ tick: 0, numerator: 4, denominator: 4 }, { tick: 960, numerator: 5, denominator: 4 },
      { tick: 960, numerator: 3, denominator: 4, metronome: 36 }];
    const s = new ProjectSession(p);
    s.batch([
      { cmd: 'tempo.set', args: { at: 960, bpm: 120 } },
      { cmd: 'meter.add', args: { at: 960, numerator: 6, denominator: 8 } },
      { cmd: 'marker.create', args: { name: 'seconds', at: { seconds: 1.5 } } },
      { cmd: 'marker.create', args: { name: 'BBT', at: '2:3:0' } },
    ], { ...opts(s), label: 'change and use timing' });
    expect(s.project.markers?.map(m => m.tick)).toEqual([1440, 1440]);
    expect(s.project.timeSignatures.filter(e => e.tick === 960)).toEqual([{ tick: 960, numerator: 6, denominator: 8, metronome: 36 }]);
    s.step('undo', s.selection, 'agent');
    expect(s.project.tempos).toEqual(p.tempos);
    expect(s.project.timeSignatures).toEqual(p.timeSignatures);
    s.batch([
      { cmd: 'tempo.remove', args: { at: 960 } },
      { cmd: 'meter.remove', args: { at: 960 } },
    ], { ...opts(s), label: 'remove both timing nodes' });
    expect(createTempoMap(s.project).at(1000).bpm).toBe(120);
    expect(createMeterMap(s.project).at(1000).numerator).toBe(4);
    expect(s.project.tempos).toHaveLength(1);
    expect(s.project.timeSignatures).toHaveLength(1);
  });

  it('keeps a cropped first onset exactly on the inclusive left boundary of a duplicated section', () => {
    const p = createProject(), pattern = p.patterns[0], region = p.regions[0];
    Object.assign(region, { start: 1000, offset: 1, length: 200 });
    pattern.notes = [newNote(1, 60, 12), newNote(81, 62, 24), newNote(201, 64, 48)];
    p.sections = [{ id: 'phrase', start: 1000, length: 200, name: 'phrase' }];
    const s = new ProjectSession(p);
    s.execute('section.duplicate', { sectionId: 'phrase', start: 2500 }, opts(s));
    expect(occurrences(s)).toEqual([[1, 1000, 12], [81, 1080, 24], [1, 2500, 12], [81, 2580, 24]]);
    expect(s.project.regions[1].offset).toBe(1);
  });

  it('splits and repositions a cropped loop without dropping the downbeat, duplicating the cut, or altering durations', () => {
    const p = createProject(), pattern = p.patterns[0], region = p.regions[0];
    p.ppq = 480;
    pattern.length = 480;
    pattern.notes = [newNote(0, 60, 240), newNote(120, 64, 60), newNote(360, 67, 160)];
    Object.assign(region, { start: 960, offset: 120, length: 960, loop: true });
    const s = new ProjectSession(p);
    const initial = [[120, 960, 60], [360, 1200, 160], [0, 1320, 240], [120, 1440, 60], [360, 1680, 160], [0, 1800, 240]];
    expect(occurrences(s)).toEqual(initial);
    const split = s.execute('region.split', { regionId: region.id, at: 1440 }, opts(s));
    expect(occurrences(s)).toEqual(initial);
    const right = split.results[0].created![0];
    s.execute('region.move', { regionId: right, start: { beats: 6 } }, opts(s));
    expect(occurrences(s, { start: 1440, end: 2880 })).toEqual([]);
    expect(occurrences(s, { start: 2880, end: 3360 })).toEqual([[120, 2880, 60], [360, 3120, 160], [0, 3240, 240]]);
    s.step('undo', s.selection, 'agent');
    expect(occurrences(s)).toEqual(initial);
  });
});
