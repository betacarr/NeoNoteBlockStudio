import { expect, it } from 'vitest';
import { createDemo, newNote } from '../../src/core/project';
import { ProjectSession } from '../../src/core/session/session';
import { query } from '../../src/core/query/snapshot';
import { dispatch } from '../../src/agent/renderer-host';
import { measurePcm } from '../../src/audio/loudness';
import { toTick, position } from '../../src/core/commands/time-input';
import { createMeterMap } from '../../src/core/meter';
it('keeps one undo step per batch, dry-runs, guards gestures, revisions and new document sessions', async () => {
  const s = new ProjectSession(createDemo()),
    events: string[] = [];
  s.subscribe((e) => events.push(e.label));
  const params = {
    sessionId: s.sessionId,
    baseRevision: 0,
    label: '写入段落',
    commands: [
      { cmd: 'project.setMeta', args: { name: 'new' } },
      { cmd: 'tempo.set', args: { bpm: 150 } },
    ],
  };
  const req = { jsonrpc: '2.0' as const, id: 1, method: 'transact' as const, params };
  expect((await dispatch(s, { ...req, params: { ...params, dryRun: true } })).result?.diffSummary).toMatchObject({
    changed: true,
  });
  expect(s.revision).toBe(0);
  s.gesture = true;
  expect((await dispatch(s, req)).error?.data.code).toBe('BUSY_USER_GESTURE');
  s.gesture = false;
  expect((await dispatch(s, req)).result?.revision).toBe(1);
  expect(events).toEqual(['Agent: 写入段落']);
  expect((await dispatch(s, req)).error?.data.code).toBe('REVISION_CONFLICT');
  expect(s.undo()?.origin).toBe('agent');
  s.redo();
  expect(s.project.name).toBe('new');
  expect(s.revision).toBe(3);
  s.replace(createDemo(), 'open');
  expect((await dispatch(s, req)).error?.data.code).toBe('SESSION_CHANGED');
  expect(s.future.current.length + s.history.current.length).toBe(0);
});
it('limits items across a batch before publishing any command', () => {
  const s = new ProjectSession(createDemo()),
    args = { patternId: s.project.patterns[0].id, notes: Array.from({ length: 2501 }, () => ({ tick: 0, midi: 60 })) };
  expect(() =>
    s.batch(
      [
        { cmd: 'note.add', args },
        { cmd: 'note.add', args },
      ],
      { sessionId: s.sessionId, baseRevision: 0, origin: 'agent', label: 'over' },
    ),
  ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  expect(s.revision).toBe(0);
});
it('pages 100,000 notes, with both clocks after a region offset and a meter change', () => {
  const p = createDemo(),
    pat = p.patterns[0],
    r = p.regions[0];
  pat.notes = Array.from({ length: 100000 }, (_, i) => newNote(i, 60));
  pat.length = 110000;
  r.length = 100000;
  r.offset = 200;
  r.start = 1920;
  p.timeSignatures.push({ tick: 1920, numerator: 3, denominator: 8 });
  const s = new ProjectSession(p);
  const page = query(s, 'query.pattern', { patternId: pat.id, page: 49 }) as { total: number; items: unknown[] };
  expect(page.total).toBe(100000);
  expect(page.items).toHaveLength(2000);
  const flat = query(s, 'query.notes', { trackId: r.trackId, range: { start: 1920, end: 1922 } }) as {
    items: { local: { tick: number }; absolute: { bbt: string } }[];
  };
  expect(flat.items.map((n) => n.local.tick)).toEqual([200, 201]);
  expect(flat.items[0].absolute.bbt).toBe('2:1:0');
  expect(toTick(p, '2:2:120')).toBe(2520);
  expect(position(createMeterMap(p), 2520).bbt).toBe('2:2:120');
});
it('keeps 80 steps with revision metadata and protects locked tracks during agent history navigation', () => {
  const s = new ProjectSession(createDemo());
  for (let i = 0; i < 82; i++)
    s.transact({ origin: 'user', label: 'user' }, (p) => {
      p.description = String(i);
    });
  expect(s.history.current).toHaveLength(80);
  expect(s.history.current[0].revision).toBe(3);
  s.transact({ origin: 'user', label: 'lock' }, (p) => {
    p.tracks[0].locked = true;
  });
  expect(() => s.step('undo', s.selection, 'agent')).toThrow(expect.objectContaining({ code: 'LOCKED' }));
});
it('reports gated stereo LUFS, physical sample peak and duration', () => {
  const sr = 48000,
    tone = Float32Array.from({ length: sr * 2 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / sr));
  const stats = measurePcm([tone, tone], sr);
  expect(stats.peakDbFS).toBeCloseTo(-20, 3);
  expect(stats.lufs).toBeCloseTo(-20, 1);
  expect(stats.duration).toBe(2);
  expect(measurePcm([new Float32Array(sr), new Float32Array(sr)], sr).lufs).toBeNull();
});

it('finds just the region windows overlapping the half-open range', () => {
  const s = new ProjectSession(createDemo()),
    r = s.project.regions[0];
  r.start = 200;
  r.length = 300;
  const find = (start: number, end: number) =>
    query(s, 'query.regions', { trackId: r.trackId, range: { start, end } }) as { total: number; items: { id: string }[] };
  expect(find(150, 200).total).toBe(0);
  expect(find(490, 520).items[0].id).toBe(r.id);
  expect(find(500, 520).total).toBe(0);
});
it('counts notes removed by whole-track operations in the same budget as explicit edits', () => {
  const p = createDemo(),
    first = p.patterns[0];
  first.notes = Array.from({ length: 4999 }, (_, i) => newNote(i, 60));
  const s = new ProjectSession(p),
    calls = [
      { cmd: 'track.delete', args: { trackId: p.regions[0].trackId } },
      {
        cmd: 'note.add',
        args: {
          patternId: p.patterns[1].id,
          notes: [
            { tick: 1, midi: 60 },
            { tick: 2, midi: 62 },
          ],
        },
      },
    ];
  expect(() => s.batch(calls, { sessionId: s.sessionId, baseRevision: 0, origin: 'agent', label: 'too many' })).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  );
  expect(s.project).toBe(p);
  expect(s.history.current).toHaveLength(0);
});

it('converts elapsed seconds from the onset across tempo boundaries', () => {
  const p = createDemo();
  p.tempos = [
    { tick: 0, bpm: 120 },
    { tick: p.ppq, bpm: 60 },
  ];
  const s = new ProjectSession(p);
  const start = p.ppq / 2;
  const args = { patternId: p.patterns[0].id, notes: [{ tick: start, duration: { seconds: 0.75 }, midi: 60 }] };
  s.execute('note.add', args, { sessionId: s.sessionId, baseRevision: 0, origin: 'agent' });
  expect(s.project.patterns[0].notes.at(-1)?.duration).toBe(p.ppq);
});
