import { describe, expect, it } from 'vitest';
import type { ActivityEntry, GamePoint } from '../src/agent/activity-types';
import { TempoMap } from '../src/core/time';
import { createProject, newNote } from '../src/core/project';
import { pianoAgentFrame, pianoAgentNote, planPianoAgentActivity } from '../src/ui/piano-agent-activity';
import { pianoGameMarkerGroups, pianoGameRulerMarks, planPianoGameInspection } from '../src/ui/piano-game-tick';

const project = createProject();
const pattern = project.patterns[0], track = project.tracks[0];
const region = { ...project.regions[0], start: 100, offset: 80, length: 300, loop: true };
const entry = (additional: Partial<ActivityEntry>): ActivityEntry => ({
  id: 'edit', sessionId: 'local', startedAt: 1, revision: 1, command: 'note.update', category: 'edit',
  title: '', summary: '', status: 'success', ...additional,
});
const plan = (additional: Partial<ActivityEntry>) => planPianoAgentActivity(entry(additional), pattern.id, track.id, 100, region);

describe('piano agent activity', () => {
  it('bounds the amount of animated work in large batches and uses the total for sampled changes', () => {
    const changes = Array.from({ length: 256 }, (_, tick) => ({ patternId: pattern.id, after: newNote(tick, 64) }));
    for (const [count, tier, detail] of [[32, 0, 32], [33, 1, 33], [256, 1, 96], [257, 2, 32], [2000, 2, 32], [2001, 3, 0]]) {
      const result = plan({ changes: changes.slice(0, count), counts: { added: count, edited: 0, removed: 0 } });
      expect(result).toMatchObject({ count, tier, changes: expect.any(Map) });
      expect(result?.changes.size).toBe(detail);
    }
  });

  it('interpolates pitch, duration, velocity and onset from the same eased time', () => {
    const before = { ...newNote(12, 64, 60), velocity: .3 };
    const after = { ...before, tick: 32, midi: 68, duration: 100, velocity: .7 };
    const change = { patternId: pattern.id, before, after };
    const result = plan({ changes: [change] })!;
    const frame = pianoAgentFrame(result, 230, 'full', false);
    expect(frame.move).toBe(.875);
    expect(pianoAgentNote(after, change, frame.move)).toMatchObject({ tick: 29.5, midi: 67.5, duration: 95, velocity: .6499999999999999 });
    expect(pianoAgentNote({ ...after, tick: 40 }, change, frame.move).tick).toBe(40);
  });

  it('projects absolute queries through clip offsets and loop wraps and leaves pattern-local ranges intact', () => {
    const range = { start: 110, end: 150 };
    expect(plan({ command: 'query.notes', category: 'query', range })?.ranges).toEqual([{ start: 90, end: 100 }, { start: 0, end: 30 }]);
    expect(plan({ command: 'query.pattern', category: 'query', range })?.ranges).toEqual([range]);
    expect(plan({ command: 'query.notes', category: 'query', range, trackId: 'another' })).toBeUndefined();
    expect(plan({ command: 'query.notes', category: 'query', range, status: 'rollback' })).toBeUndefined();
  });
});

describe('piano Game Tick ruler', () => {
  const point = (id: string, localTick: number, absoluteTick: number, collision: boolean): GamePoint => ({
    id, regionId: region.id, patternId: pattern.id, trackId: track.id, midi: 66,
    localTick, absoluteTick, gameTick: Math.round(absoluteTick / 5), errorMs: 0,
    notesAtGameTick: 2, distinctOnsetsAtGameTick: collision ? 2 : 1,
  });

  it('uses the selected loop pass and sorts wrapped source positions without mixing other occurrences', () => {
    const first = point('a', 90, 110, true), next = point('a', 90, 210, false), wrap = point('b', 12, 232, false);
    const activity = entry({ command: 'query.gameTicks', category: 'query', game: {
      targetTps: 20, points: [first, next, wrap, { ...wrap, regionId: 'other' }], collisionGameTicks: 1, sharedGameTicks: 2,
    } });
    const review = planPianoGameInspection(activity, pattern.id, track.id, 100, region, next)!;
    expect(review.points).toEqual([next, wrap]);
    expect(review.spans).toEqual([{ local: { start: 80, end: 100 }, origin: 120 }, { local: { start: 0, end: 80 }, origin: 220 }]);
    expect(planPianoGameInspection(activity, pattern.id, track.id, 100, region)?.points).toEqual([first]);
  });

  it('places real game divisions across a tempo change, and distinguishes shared chords from timing collisions', () => {
    const straight = { ...region, start: 0, offset: 0, length: 240, loop: false };
    const tempo = new TempoMap(100, [{ tick: 0, bpm: 60 }, { tick: 100, bpm: 120 }]);
    const review = planPianoGameInspection(entry({ command: 'query.gameTicks', category: 'query', game: {
      targetTps: 20, points: [point('chord', 10, 10, false), point('clash', 21, 21, true)],
      collisionGameTicks: 1, sharedGameTicks: 2,
    } }), pattern.id, track.id, 240, straight)!;
    const marks = pianoGameRulerMarks(review, tempo, { start: 0, end: 240 }, 4);
    expect(marks).toContainEqual({ tick: 100, gameTick: 20 });
    expect(marks.find(mark => mark.gameTick === 21)?.tick).toBeCloseTo(110);
    expect(pianoGameMarkerGroups(review, tempo, tick => 58 + tick * 4, 58, 500).map(group => group.collision)).toEqual([false, true]);
  });
});
