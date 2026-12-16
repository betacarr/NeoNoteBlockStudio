import { expect, it } from 'vitest';
import { dispatch } from '../../src/agent/renderer-host';
import { createProject, newNote, newTrack, uid } from '../../src/core/project';
import { ProjectSession } from '../../src/core/session/session';
import { gameTickPage } from '../../src/core/query/game-ticks';

function fixture() {
  const project = createProject();
  project.ppq = 100;
  project.tempos = [{ tick: 0, bpm: 120 }, { tick: 100, bpm: 60 }];
  const [track] = project.tracks;
  const [pattern] = project.patterns;
  const [region] = project.regions;
  track.muted = true;
  pattern.length = 20;
  pattern.notes = [newNote(2, 60, 1), newNote(2, 64, 1), newNote(12, 62, 1), newNote(13, 65, 1)];
  Object.assign(region, { start: 100, offset: 2, length: 40, loop: true });

  const otherTrack = newTrack('Other');
  const otherPattern = { id: uid(), name: 'Other', length: 20, notes: [newNote(0, 72, 1)] };
  project.tracks.push(otherTrack);
  project.patterns.push(otherPattern);
  project.regions.push({
    id: uid(), trackId: otherTrack.id, patternId: otherPattern.id,
    start: 101, offset: 0, length: 20, loop: false,
  });
  return { session: new ProjectSession(project), project, track, pattern, region };
}

const read = (session: ProjectSession, args: Record<string, unknown>) => dispatch(session, {
  jsonrpc: '2.0', id: 1, method: 'query', params: { cmd: 'query.gameTicks', args },
});

async function page(session: ProjectSession, args: Record<string, unknown> = {}) {
  const reply = await read(session, { targetTps: 20, ...args });
  expect(reply.error).toBeUndefined();
  return reply.result?.data as ReturnType<typeof gameTickPage>;
}

it('projects score occurrences from the project origin across a tempo change and a loop without changing the session', async () => {
  const { session, project, track, pattern, region } = fixture();
  const before = structuredClone(project);
  const result = await page(session);
  expect(result).toMatchObject({
    targetTps: 20, rounding: 'nearest', total: 9, sharedGameTicks: 4, collisionGameTicks: 3, nextPage: null,
  });
  expect(result.items.map(row => [row.absoluteTick, row.gameTick])).toEqual([
    [100, 10], [100, 10], [101, 10], [110, 12], [111, 12], [120, 14], [120, 14], [130, 16], [131, 16],
  ]);
  expect(result.items[0]).toEqual({
    id: pattern.notes[0].id, regionId: region.id, trackId: track.id, patternId: pattern.id,
    midi: 60, localTick: 2, absoluteTick: 100, gameTick: 10, notesAtGameTick: 3, distinctOnsetsAtGameTick: 2,
  });
  expect(result.items[5]).toMatchObject({
    id: pattern.notes[0].id, localTick: 2, notesAtGameTick: 2, distinctOnsetsAtGameTick: 1,
  });
  expect(session.project).toBe(project);
  expect(session.project).toEqual(before);
  expect(session.revision).toBe(0);
  expect(session.history.current).toHaveLength(0);
});

it('groups across pages after applying the track and half-open onset filters', async () => {
  const { session, track } = fixture();
  const args = { trackId: track.id, range: { start: 110, end: 131 }, limit: 1, collisionsOnly: true };
  const first = await page(session, args);
  const second = await page(session, { ...args, page: 1 });
  const empty = await page(session, { ...args, page: 2 });
  expect(first).toMatchObject({ total: 2, sharedGameTicks: 2, collisionGameTicks: 1, nextPage: 1 });
  expect(second).toMatchObject({ total: 2, sharedGameTicks: 2, collisionGameTicks: 1, nextPage: null });
  expect(empty).toMatchObject({ total: 2, sharedGameTicks: 2, collisionGameTicks: 1, items: [], nextPage: null });
  expect([...first.items, ...second.items]).toMatchObject([
    { absoluteTick: 110, gameTick: 12, notesAtGameTick: 2, distinctOnsetsAtGameTick: 2 },
    { absoluteTick: 111, gameTick: 12, notesAtGameTick: 2, distinctOnsetsAtGameTick: 2 },
  ]);
  const loop = await page(session, { trackId: track.id, limit: 1, collisionsOnly: true });
  expect(loop).toMatchObject({ total: 4, sharedGameTicks: 4, collisionGameTicks: 2, items: [{ absoluteTick: 110 }] });
});

it('validates target rates and reports projection overflow through the query protocol', async () => {
  const { session } = fixture();
  for (const args of [{}, { targetTps: 0 }, { targetTps: -1 }, { targetTps: Infinity }, { targetTps: NaN }, { targetTps: '20' }]) {
    expect((await read(session, args)).error?.data.code).toBe('VALIDATION_FAILED');
  }
  expect((await read(session, { targetTps: Number.MAX_VALUE })).error?.data.code).toBe('LIMIT_EXCEEDED');
  const result = await page(session, { targetTps: Number.MIN_VALUE });
  expect(result).toMatchObject({ total: 9, sharedGameTicks: 1, collisionGameTicks: 1 });
  expect(result.items.every(row => row.gameTick === 0)).toBe(true);
});
