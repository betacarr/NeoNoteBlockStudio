import { describe, expect, it } from 'vitest';
import { TempoMap } from '../src/core/time';

describe('Game Tick positions', () => {
  it('rounds exact halves later even when floating-point seconds put them below the midpoint', () => {
    const map = new TempoMap(25, [{ tick: 0, bpm: 96 }]);
    expect(Math.round(map.seconds(1) * 20)).toBe(0);
    expect(map.gameTick(0.9999999999999999, 20)).toBe(0);
    expect(map.gameTick(1, 20)).toBe(1);
    expect(map.gameTick(1.0000000000000002, 20)).toBe(1);
  });

  it('integrates each tempo from the song origin before rounding the absolute position', () => {
    const map = new TempoMap(25, [{ tick: 0, bpm: 96 }, { tick: 1, bpm: 32 }]);
    expect(map.gameTick(0, 20)).toBe(0);
    expect(map.gameTick(1, 20)).toBe(1); // 0.5 Game Tick before the change
    expect(map.gameTick(2, 20)).toBe(2); // 0.5 before + 1.5 after
    expect(map.gameTick(3, 20)).toBe(4); // 0.5 before + 3 after
  });

  it('uses the saved decimal TPS at fractional-rate rounding boundaries', () => {
    const map = new TempoMap(4, [{ tick: 0, bpm: 125 }]);
    expect(map.gameTick(1, 12.499999999999998)).toBe(1);
    expect(map.gameTick(1, 12.5)).toBe(2);
    expect(map.gameTick(1, 12.500000000000002)).toBe(2);
    expect(map.gameTick(1, Number.MIN_VALUE)).toBe(0);
  });

  it('validates inputs and rejects a rounded position outside the safe integer range', () => {
    const map = new TempoMap(1, [{ tick: 0, bpm: 60 }]);
    for (const tick of [-1, NaN, Infinity]) expect(() => map.gameTick(tick, 20)).toThrow(RangeError);
    for (const rate of [-1, 0, NaN, Infinity]) expect(() => map.gameTick(1, rate)).toThrow(RangeError);
    expect(map.gameTick(0, Number.MAX_VALUE)).toBe(0);
    expect(map.gameTick(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => map.gameTick(Number.MAX_SAFE_INTEGER, 2)).toThrow('Game Tick position exceeds Number.MAX_SAFE_INTEGER.');
  });
});
