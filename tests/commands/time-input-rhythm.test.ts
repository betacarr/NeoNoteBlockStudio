import { describe, expect, it } from 'vitest';
import { durationTicks, position, timeInput, toTick } from '../../src/core/commands/time-input';
import { validateArgs } from '../../src/core/commands/schema';
import { createMeterMap } from '../../src/core/meter';
import { createProject } from '../../src/core/project';
import { query } from '../../src/core/query/snapshot';
import { ProjectSession } from '../../src/core/session/session';

describe('agent musical time inputs', () => {
  it.each([96, 97, 480, 960])('distinguishes quarter-note beats and 7/8 meter beats at PPQ %i', (ppq) => {
    const project = createProject();
    project.ppq = ppq;
    project.timeSignatures = [{ tick: 0, numerator: 7, denominator: 8 }];
    expect(toTick(project, { beats: 1.5 })).toBe(Math.round(1.5 * ppq));
    expect(toTick(project, '1:2:1')).toBe(Math.round(ppq / 2) + 1);
    expect(toTick(project, '2:1:0')).toBe(Math.round(3.5 * ppq));
    expect(() => toTick(project, '1:8:0')).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => toTick(project, `1:1:${Math.round(ppq / 2)}`)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });

  it.each([1.5, { tick: 1.5 }, '1:1:1.5', '1:1:15e-1'])('rejects explicit noninteger ticks from %j', (input) => {
    const project = createProject();
    expect(() => validateArgs(timeInput, input)).toThrow(/整数/);
    expect(() => toTick(project, input)).toThrow(/整数/);
    const session = new ProjectSession(project);
    expect(() => session.execute('marker.create', { at: input, name: 'bad' }, {
      sessionId: session.sessionId, origin: 'agent', baseRevision: 0,
    })).toThrow(/整数/);
    expect(() => query(session, 'query.notes', { range: { start: input, end: 100 } })).toThrow(/整数/);
  });

  it('truncates a 3/4 bar at a meter change and starts a new 7/8 bar there', () => {
    const project = createProject();
    project.ppq = 96;
    project.timeSignatures = [
      { tick: 0, numerator: 3, denominator: 4 },
      { tick: 1001, numerator: 7, denominator: 8 },
      { tick: 1337, numerator: 3, denominator: 16 },
    ];
    const meter = createMeterMap(project);
    expect(toTick(project, '4:2:40')).toBe(1000);
    expect(() => toTick(project, '4:2:41')).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => toTick(project, '4:3:0')).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(toTick(project, '5:2:0')).toBe(1049);
    expect(position(meter, 1049).bbt).toBe('5:2:0');
    expect(toTick(project, '6:3:1')).toBe(1386);
  });

  it('retains a partial bar for a meter change one tick after a barline', () => {
    const project = createProject();
    project.ppq = 480;
    project.timeSignatures = [
      { tick: 0, numerator: 4, denominator: 4 },
      { tick: 1921, numerator: 7, denominator: 8 },
    ];
    expect(toTick(project, '2:1:0')).toBe(1920);
    expect(toTick(project, '3:1:0')).toBe(1921);
  });

  it.each([[97, 8], [3, 16], [1, 32768]])('round trips integer BBT through PPQ %i and denominator %i', (ppq, denominator) => {
    const project = createProject();
    project.ppq = ppq;
    project.timeSignatures = [{ tick: 0, numerator: 5, denominator }];
    const meter = createMeterMap(project);
    for (const tick of [...Array.from({ length: 600 }, (_, i) => i), 1e12]) {
      const { bbt } = position(meter, tick);
      expect(() => validateArgs(timeInput, bbt)).not.toThrow();
      expect(toTick(project, bbt)).toBe(tick);
      expect(toTick(project, { tick })).toBe(tick);
    }
  });

  it.each([[1, 3, 8], [1, 7, 32], [1, 1, 32768], [2, 11, 64]])(
    'resolves coincident grid boundaries at PPQ %i, meter %i/%i',
    (ppq, numerator, denominator) => {
      const project = createProject();
      project.ppq = ppq;
      project.timeSignatures = [
        { tick: 0, numerator, denominator },
        { tick: 67, numerator: numerator + 1, denominator },
      ];
      const meter = createMeterMap(project);
      expect(toTick(project, '1:1:0')).toBe(0);
      for (const start of [0, 32, 67, 1e12 - 100]) {
        for (let tick = start; tick < start + 100; tick++) {
          const point = meter.at(tick);
          expect(point.beatStart).toBeLessThanOrEqual(tick);
          expect(point.beatEnd).toBeGreaterThan(tick);
          expect(meter.barSnap(tick, 'floor')).toBeLessThanOrEqual(tick);
          expect(meter.barSnap(tick, 'ceil')).toBeGreaterThanOrEqual(tick);
          expect(toTick(project, position(meter, tick).bbt)).toBe(tick);
        }
        for (const scale of [0.01, 0.2, 40, 1024]) {
          const marks = meter.grid(start, start + 100, scale, ppq / 3);
          expect(marks.length).toBeLessThanOrEqual(101);
          let previous = start - 1;
          for (const { tick, bar, beat, kind, label } of marks) {
            expect(Number.isInteger(tick)).toBe(true);
            expect(tick).toBeGreaterThan(previous);
            expect(tick).toBeLessThanOrEqual(start + 100);
            expect(meter.at(tick)).toMatchObject({ bar, beat });
            if (label) expect(label).toBe(kind === 'bar' ? String(bar) : `${bar}.${beat}`);
            previous = tick;
          }
        }
      }
    },
  );

  it('accepts BBT returned by the project query at a rounded beat boundary', () => {
    const project = createProject();
    project.ppq = 97;
    project.timeSignatures = [{ tick: 0, numerator: 6, denominator: 8 }];
    const tick = 49;
    const session = new ProjectSession(project);
    const options = { sessionId: session.sessionId, origin: 'agent' as const };
    session.execute('marker.create', { at: { tick }, name: '原位置' }, { ...options, baseRevision: 0 });
    const summary = query(session, 'query.summary') as { markers: { tick: number; bbt: string }[] };
    expect(summary.markers[0]).toMatchObject({ tick, bbt: '1:2:0' });
    session.execute('marker.create', { at: summary.markers[0].bbt, name: '回填' }, { ...options, baseRevision: 1 });
    expect(session.project.markers?.map((marker) => marker.tick)).toEqual([tick, tick]);
  });

  it('uses the active speed on each side of tempo changes for absolute and elapsed time', () => {
    const project = createProject();
    project.ppq = 96;
    project.tempos = [
      { tick: 0, bpm: 120 },
      { tick: 96, bpm: 60 },
      { tick: 192, bpm: 240 },
    ];
    expect(toTick(project, { seconds: 0.5 })).toBe(96);
    expect(toTick(project, { seconds: 1.5 })).toBe(192);
    expect(toTick(project, { seconds: 1.75 })).toBe(288);
    expect(durationTicks(project, { seconds: 0.75 }, 48)).toBe(96);
    expect(durationTicks(project, { seconds: 1.5 }, 48)).toBe(240);
    expect(durationTicks(project, { seconds: 0 }, 48)).toBe(0);
    expect(durationTicks(project, { seconds: 0.00000001 }, 999_999_999_000)).toBe(0);
  });

  it('rounds absolute and elapsed time to the nearest tick with a forward midpoint', () => {
    const project = createProject();
    project.ppq = 100;
    project.tempos = [{ tick: 0, bpm: 120 }];
    for (const [beats, seconds, tick] of [[0.1249, 0.06245, 12], [0.125, 0.0625, 13], [0.1251, 0.06255, 13]]) {
      expect(toTick(project, { beats })).toBe(tick);
      expect(toTick(project, { seconds })).toBe(tick);
      expect(durationTicks(project, { beats }, 100)).toBe(tick);
      expect(durationTicks(project, { seconds }, 100)).toBe(tick);
    }
    expect(toTick(project, { beats: 0.145 })).toBe(15);
    expect(toTick(project, { seconds: 0.0725 })).toBe(15);
    expect(toTick(project, { seconds: 0.07249999999999998 })).toBe(14);
    expect(durationTicks(project, { seconds: 0.0725 }, 100)).toBe(15);
  });
});
