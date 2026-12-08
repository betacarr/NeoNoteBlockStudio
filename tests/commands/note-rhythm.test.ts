import { describe, expect, it } from 'vitest';
import { createProject, flattenNotes, newNote } from '../../src/core/project';
import { query } from '../../src/core/query/snapshot';
import { ProjectSession } from '../../src/core/session/session';

const source = { patternId: 'pattern' };
const options = (s: ProjectSession) => ({
  origin: 'agent' as const,
  sessionId: s.sessionId,
  baseRevision: s.revision,
  label: 'Edit source notes',
});

function fixture() {
  const p = createProject();
  p.ppq = 480;
  p.tempos.push({ tick: 480, bpm: 60 });
  p.timeSignatures.push({ tick: 1920, numerator: 3, denominator: 8 });
  const pattern = p.patterns[0];
  pattern.id = source.patternId;
  pattern.length = 2640;
  pattern.notes = [{ ...newNote(361, 60, 30), id: 'first' }, { ...newNote(480, 62, 12), id: 'second' }];
  Object.assign(p.regions[0], { id: 'leader', ...source, start: 3840, length: 2520, offset: 120 });
  return p;
}

describe('MCP note timing', () => {
  it('quantizes against independently rounded triplet grid points and keeps them stable on repeat', () => {
    const p = fixture(), pat = p.patterns[0];
    p.ppq = 97;
    pat.notes = [15, 16, 48, 49, 192].map(tick => newNote(tick, 60, 7));
    const s = new ProjectSession(p);
    const args = { patternId: pat.id, noteIds: pat.notes.map(n => n.id), step: { beats: 1 / 3 } };
    s.execute('note.quantize', args, options(s));
    const expected = [0, 32, 32, 65, 194];
    expect(s.project.patterns[0].notes.map(n => n.tick)).toEqual(expected);
    const revision = s.revision;
    s.execute('note.quantize', args, options(s));
    expect(s.revision).toBe(revision);
  });
  it('adds mixed local time inputs and measures each duration in the requested units', () => {
    const s = new ProjectSession(fixture());
    const { results } = s.execute('note.add', {
      ...source,
      notes: [
        { tick: { tick: 240 }, midi: 'C4', duration: 12 },
        { tick: { beats: 0.75 }, midi: 63, duration: { seconds: 0.375 } },
        { tick: { seconds: 0.75 }, midi: 64, duration: { beats: 0.125 } },
        { tick: '2:2:5', midi: 65, duration: '1:2:0' },
        { tick: 0, midi: 66 },
      ],
    }, options(s));
    const notes = s.project.patterns[0].notes.slice(2);
    expect(results[0].created).toEqual(notes.map((n) => n.id));
    expect(notes.map(({ tick, duration }) => [tick, duration])).toEqual([
      [240, 12], [360, 240], [600, 60], [2165, 480], [0, 240],
    ]);
  });

  it('rounds a beat-based end once when the entered decimals add to a half-tick', () => {
    const p = fixture();
    p.ppq = 100;
    const s = new ProjectSession(p);
    s.execute('note.add', {
      ...source,
      notes: [
        { tick: { beats: 0.001 }, midi: 60, duration: { beats: 0.144 } },
        { tick: { beats: 0.145 }, midi: 61 },
      ],
    }, options(s));
    expect(s.project.patterns[0].notes.slice(-2)).toMatchObject([
      { tick: 0, duration: 15 },
      { tick: 15 },
    ]);
  });

  it('keeps humanized timing integral and reproducible', () => {
    const first = new ProjectSession(fixture()), second = new ProjectSession(fixture());
    const args = { ...source, noteIds: ['first', 'second'], seed: 1337, ticks: 20 };
    for (const s of [first, second]) s.execute('note.humanize', args, options(s));
    const onsets = first.project.patterns[0].notes.map(note => note.tick);
    expect(onsets).toEqual(second.project.patterns[0].notes.map(note => note.tick));
    expect(onsets).not.toEqual([361, 480]);
    expect(onsets.every(Number.isInteger)).toBe(true);
  });

  it('uses the updated local start for seconds durations and leaves other durations intact', () => {
    const s = new ProjectSession(fixture());
    s.execute('note.update', {
      ...source,
      updates: [
        { noteId: 'first', patch: { tick: { beats: 2 }, duration: { seconds: 0.25 } } },
        { noteId: 'second', patch: { tick: 1 } },
      ],
    }, options(s));
    expect(s.project.patterns[0].notes).toMatchObject([{ tick: 960, duration: 120 }, { tick: 1, duration: 12 }]);
    expect(flattenNotes(s.project).map((n) => n.absoluteTick)).toEqual([4680]);
  });

  it('can set zero seconds on an integer onset', () => {
    const p = fixture();
    p.patterns[0].notes[0].tick = 480;
    const s = new ProjectSession(p);
    s.execute('note.update', {
      ...source,
      updates: [{ noteId: 'first', patch: { duration: { seconds: 0 } } }],
    }, options(s));
    expect(s.project.patterns[0].notes[0]).toMatchObject({ tick: 480, duration: 0 });
  });

  it('queries shared and looped occurrences in absolute time and source notes in local time', () => {
    const p = fixture();
    p.regions.push({ ...p.regions[0], id: 'loop', start: 10000, length: 5700, offset: 300, loop: true });
    const s = new ProjectSession(p);
    s.execute('note.quantize', { ...source, noteIds: ['first'], step: { tick: 25 } }, options(s));
    const local = query(s, 'query.pattern', { ...source, range: { start: 350, end: 480 } });
    expect(local).toMatchObject({ total: 1, items: [{ id: 'first', tick: 350, duration: { tick: 30 } }] });
    const absolute = query(s, 'query.notes', { range: { start: 10050, end: 15330 } });
    expect(absolute).toMatchObject({
      total: 4,
      items: [
        { id: 'first', local: { tick: 350 }, absolute: { tick: 10050 } },
        { id: 'second', local: { tick: 480 }, absolute: { tick: 10180 } },
        { id: 'first', local: { tick: 350 }, absolute: { tick: 12690 } },
        { id: 'second', local: { tick: 480 }, absolute: { tick: 12820 } },
      ],
    });
  });

  it('copies a source note through add and batches moves and quantization into one undoable edit', () => {
    const s = new ProjectSession(fixture());
    const before = s.project;
    const { tick, duration, midi } = before.patterns[0].notes[0];
    const commands = [
      { cmd: 'note.add', args: { ...source, notes: [{ tick: tick + 720, midi, duration }] } },
      { cmd: 'note.update', args: { ...source, updates: [{ noteId: 'second', patch: { tick: 422 } }] } },
      { cmd: 'note.quantize', args: { ...source, noteIds: ['second'], step: { beats: 0.25 } } },
    ];
    const preview = s.batch(commands, { ...options(s), dryRun: true });
    expect(preview.diffSummary).toMatchObject({ changed: true, created: 1, affected: 2 });
    expect(s.project).toBe(before);
    expect(s.revision).toBe(0);
    expect(s.history.current).toHaveLength(0);
    const result = s.batch(commands, options(s));
    const copied = s.project.patterns[0].notes[2];
    expect(copied).toMatchObject({ tick: 1081, duration: 30, midi: 60, id: result.results[0].created![0] });
    expect(copied.id).not.toBe('first');
    expect(s.project.patterns[0].notes[0]).toEqual(before.patterns[0].notes[0]);
    expect(s.project.patterns[0].notes[1].tick).toBe(480);
    expect(s.history.current).toHaveLength(1);
    s.undo();
    expect(s.project).toBe(before);
  });

  it.each([false, true])('grows a shared source independent of placement order (reversed = %s)', (reverse) => {
    const p = fixture();
    p.regions.push(
      { ...p.regions[0], id: 'follower', start: 8000, length: 2640, offset: 0 },
      { ...p.regions[0], id: 'cropped', start: 12000, length: 800, offset: 600 },
      { ...p.regions[0], id: 'loop', start: 16000, length: 6500, offset: 360, loop: true },
    );
    if (reverse) p.regions.reverse();
    const s = new ProjectSession(p);
    s.execute('note.add', { ...source, notes: [{ tick: 2641, midi: 67 }] }, options(s));
    expect(s.project.patterns[0].length).toBe(3360);
    expect(Object.fromEntries(s.project.regions.map((r) => [r.id, r.length]))).toEqual({
      leader: 3240, follower: 3360, cropped: 800, loop: 6500,
    });
    expect(flattenNotes(s.project).filter((n) => n.midi === 67).map((n) => n.absoluteTick)).toEqual([
      6361, 10641, 18281, 21641,
    ]);
  });

  it('keeps a single placement aligned to its timeline meter when its source grows', () => {
    const p = fixture();
    const s = new ProjectSession(p);
    s.execute('note.update', {
      ...source,
      updates: [{ noteId: 'first', patch: { tick: 2641 } }],
    }, options(s));
    expect(s.project.patterns[0].length).toBe(3240);
    expect(s.project.regions[0].length).toBe(3120);
  });

  it('supports an unplaced source and grows it only enough to include a new onset', () => {
    const p = fixture();
    p.regions = [];
    const s = new ProjectSession(p);
    s.execute('note.add', { ...source, notes: [{ tick: 2641, midi: 67 }] }, options(s));
    expect(s.project.patterns[0].length).toBe(2642);
    expect(s.project.regions).toEqual([]);
  });

  it.each([
    ['note.update', { updates: [{ noteId: 'first', patch: { tick: 0 } }, { noteId: 'first', patch: { tick: 30 } }] }, 'VALIDATION_FAILED'],
    ['note.quantize', { noteIds: ['first', 'first'], step: 30 }, 'VALIDATION_FAILED'],
    ['note.quantize', { noteIds: ['first'], step: 0 }, 'VALIDATION_FAILED'],
    ['note.update', { updates: [{ noteId: 'first', patch: { tick: 1e12 } }] }, 'VALIDATION_FAILED'],
    ['note.update', { updates: [{ noteId: 'first', patch: { duration: { beats: 1e12 } } }] }, 'VALIDATION_FAILED'],
    ['note.update', { updates: [{ noteId: 'first', patch: { tick: 0 } }, { noteId: 'missing', patch: { tick: 30 } }] }, 'NOT_FOUND'],
  ])('rolls back the whole transaction when %s rejects %j', (cmd, args, code) => {
    const s = new ProjectSession(fixture());
    const before = s.project;
    expect(() => s.batch([
      { cmd: 'note.add', args: { ...source, notes: [{ tick: 240, midi: 65 }] } },
      { cmd, args: { ...source, ...args } },
    ], options(s))).toThrow(expect.objectContaining({ code }));
    expect(s.project).toBe(before);
    expect(s.revision).toBe(0);
    expect(s.history.current).toHaveLength(0);
  });
});
