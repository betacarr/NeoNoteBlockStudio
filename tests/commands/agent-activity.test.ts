import { expect, it } from 'vitest';
import { beginActivity, finishActivity } from '../../src/agent/activity';
import { activityPayload } from '../../src/agent/activity-payload';
import { dispatch } from '../../src/agent/renderer-host';
import type { Request } from '../../src/agent/protocol';
import { createDemo, newNote } from '../../src/core/project';
import { ProjectSession, type BatchTrace } from '../../src/core/session/session';

async function recordRequest(session: ProjectSession, method: Request['method'], params: Request['params']) {
  const request: Request = {
    jsonrpc: '2.0', id: 'request-42', method,
    params: { sessionId: session.sessionId, baseRevision: session.revision, ...params },
  };
  const before = session.project;
  const running = beginActivity(session, request, { ticket: 'ticket-1', clientId: 'authenticated-client', startedAt: 250 });
  let trace: BatchTrace | undefined;
  const reply = await dispatch(session, request, undefined, (value) => { trace = value; });
  const finished = finishActivity(running, reply, {
    before, after: session.project, endRevision: session.revision,
    selectionRegionId: session.selection.regionId, dryRun: params.dryRun, trace, finishedAt: 270,
  });
  return { running, finished, reply };
}

it('captures a dry-run candidate, committed changes, undo and redo without retaining project snapshots', async () => {
  const s = new ProjectSession(createDemo());
  const pattern = s.project.patterns[0], note = pattern.notes[0], region = s.project.regions[0];
  const params = {
    label: '调整编曲',
    commands: [
      { cmd: 'note.transpose', args: { patternId: pattern.id, noteIds: [note.id], semitones: 2 } },
      { cmd: 'region.move', args: { regionId: region.id, start: region.start + 960 } },
      { cmd: 'project.setMeta', args: { name: 'New title' } },
    ],
  };
  const { running, finished: preview, reply } = await recordRequest(s, 'transact', { ...params, dryRun: true });
  expect(running).toMatchObject({
    id: 'ticket-1', requestId: 'request-42', clientId: 'authenticated-client', sessionId: s.sessionId,
    revision: 0, startedAt: 250, status: 'running', category: 'edit', command: 'transact',
  });
  expect(preview).toMatchObject({ id: running.id, status: 'preview', elapsedMs: 20, revision: 0, endRevision: 0,
    counts: { added: 0, removed: 0, edited: 1 },
    changes: [{ before: { midi: note.midi }, after: { midi: note.midi + 2 }, patternId: pattern.id, regionId: region.id }],
    regions: [{ before: { start: region.start }, after: { start: region.start + 960 } }],
    details: expect.arrayContaining([{ label: '名称', before: s.project.name, after: 'New title' }]),
  });
  expect(preview.changes?.[0].before).not.toBe(note);
  expect(preview.regions?.[0].before).not.toBe(region);
  expect(reply.result?.results).toEqual([]);
  expect(s.project.patterns[0]).toBe(pattern);
  expect(s.history.current).toHaveLength(0);

  const { finished: applied } = await recordRequest(s, 'transact', params);
  expect(applied).toMatchObject({ status: 'success', revision: 0, endRevision: 1, changes: preview.changes, regions: preview.regions });
  const { finished: undone } = await recordRequest(s, 'execute', { cmd: 'history.undo' });
  expect(undone).toMatchObject({ category: 'edit', status: 'success', revision: 1, endRevision: 2,
    changes: [{ before: { midi: note.midi + 2 }, after: { midi: note.midi } }],
    regions: [{ before: { start: region.start + 960 }, after: { start: region.start } }],
  });
  const { finished: redone } = await recordRequest(s, 'execute', { cmd: 'history.redo' });
  expect(redone).toMatchObject({ category: 'edit', status: 'success', revision: 2, endRevision: 3, changes: applied.changes });
});

it('identifies the failed command in an atomic rollback and distinguishes a no-op', async () => {
  const s = new ProjectSession(createDemo()), before = s.project;
  const { finished: rollback } = await recordRequest(s, 'transact', {
    commands: [
      { cmd: 'project.setMeta', args: { name: 'candidate' } },
      { cmd: 'region.move', args: { regionId: 'missing', start: 0 } },
    ],
  });
  expect(rollback).toMatchObject({ status: 'rollback', endRevision: 0, error: { code: 'NOT_FOUND' },
    summary: expect.stringContaining('第 2 步'), steps: [{ failed: false }, { failed: true }] });
  expect(rollback.changes).toBeUndefined();
  expect(s.project).toBe(before);
  const { finished: unchanged } = await recordRequest(s, 'execute', { cmd: 'project.setMeta', args: { name: before.name } });
  expect(unchanged).toMatchObject({ status: 'unchanged', endRevision: 0 });
  const { finished: stale } = await recordRequest(s, 'execute', {
    baseRevision: 102, cmd: 'project.setMeta', args: { name: 'ignored' },
  });
  expect(stale).toMatchObject({ status: 'failed', endRevision: 0, error: { code: 'REVISION_CONFLICT' } });
});

it('reports signed game-tick error using the queried tempo map and retains absolute and source clocks', async () => {
  const p = createDemo();
  p.ppq = 25;
  p.tempos = [{ tick: 0, bpm: 96 }, { tick: 2, bpm: 192 }];
  p.patterns[0].notes = [newNote(0, 60), newNote(2, 61)];
  p.regions = [{ ...p.regions[0], start: 1, length: 4, offset: 0 }];
  const s = new ProjectSession(p);
  const { finished } = await recordRequest(s, 'query', {
    cmd: 'query.gameTicks', args: { range: { start: 1, end: 4 }, targetTps: 20, trackId: p.regions[0].trackId },
  });
  expect(finished).toMatchObject({ category: 'query', status: 'success', range: { start: 1, end: 4 },
    game: { targetTps: 20, collisionGameTicks: 1, sharedGameTicks: 1, points: [
      { absoluteTick: 1, localTick: 0, gameTick: 1, notesAtGameTick: 2, distinctOnsetsAtGameTick: 2 },
      { absoluteTick: 3, localTick: 2, gameTick: 1, notesAtGameTick: 2, distinctOnsetsAtGameTick: 2 },
    ] } });
  expect(finished.game?.points[0].errorMs).toBeCloseTo(25);
  expect(finished.game?.points[1].errorMs).toBeCloseTo(-12.5);
  expect(finished.summary).toContain('20 TPS');
});

it('keeps exact totals when display snapshots and receipts are sampled', async () => {
  const s = new ProjectSession(createDemo());
  const { finished } = await recordRequest(s, 'execute', {
    cmd: 'note.add',
    args: { patternId: s.project.patterns[0].id, notes: Array.from({ length: 350 }, (_, tick) => ({ tick, midi: 60 })) },
  });
  expect(finished.counts).toEqual({ added: 350, removed: 0, edited: 0 });
  expect(finished.changes).toHaveLength(256);
  expect(finished.warnings).toEqual(expect.arrayContaining([expect.stringContaining('350')]));
  const binary = 'data:audio/wav;base64,VERY_PRIVATE';
  const payload = JSON.stringify(activityPayload({
    token: 'KEY_PRIVATE', data: 'BYTES_PRIVATE', array: [new Uint8Array(2048), binary, ...new Array(20000).fill('row')],
  }));
  expect(payload).not.toMatch(/VERY_PRIVATE|KEY_PRIVATE|BYTES_PRIVATE/);
  expect(payload.length).toBeLessThan(500);
});
