import { beatToTicks, createTempoMap } from '../time';
import { createMeterMap, type MeterMap } from '../meter';
import { MAX_PROJECT_TICK } from '../expansion';
import { requireEdit } from '../session/origin';
import { num, obj, str, union } from './schema';
import type { Project } from '../types';

const ticks = num(0, MAX_PROJECT_TICK, true);
const timeUnits = num(0, MAX_PROJECT_TICK);
const bbtPattern = '^([1-9]\\d*):([1-9]\\d*):(\\d+)$';
const bbtRegex = new RegExp(bbtPattern);
export const timeInput = {
  ...union(
    ticks,
    { ...str(48), pattern: bbtPattern, description: '小节:拍:拍内整数 tick。小节和拍从 1 开始，按工程拍号计算。' },
    obj({ tick: ticks }),
    obj({ beats: { ...timeUnits, description: '以四分音符为单位，1 拍等于工程的 PPQ。' } }),
    obj({ seconds: { ...timeUnits, description: '由工程速度图换算。' } }),
  ),
  description: 'tick 必须是整数。beats 和 seconds 可用小数，换算至最近的 tick，中点向后。',
};
export type TimeInput = number | string | { tick: number } | { beats: number } | { seconds: number };

export function calculatedTick(project: Project, value: TimeInput): number {
  let tick: number;
  if (typeof value === 'string') {
    const match = bbtRegex.exec(value);
    requireEdit(match, 'VALIDATION_FAILED', '位置格式应为 小节:拍:tick，三项均须为整数');
    const [bar, beat, subtick] = match.slice(1).map(Number);
    requireEdit([bar, beat, subtick].every(Number.isSafeInteger), 'VALIDATION_FAILED', '位置超出小节或拍');
    const position = createMeterMap(project).tickAt(bar, beat, subtick);
    requireEdit(position !== undefined, 'VALIDATION_FAILED', '位置超出小节或拍');
    tick = position;
  } else if (typeof value === 'number' || 'tick' in value) {
    tick = typeof value === 'number' ? value : value.tick;
    requireEdit(Number.isSafeInteger(tick), 'VALIDATION_FAILED', 'tick 必须是整数');
  } else if ('beats' in value) {
    tick = beatToTicks(value.beats, project.ppq);
  } else {
    tick = createTempoMap(project).musicalTick(value.seconds);
  }
  requireEdit(Number.isFinite(tick) && tick >= 0 && Math.round(tick) <= MAX_PROJECT_TICK, 'VALIDATION_FAILED', '时间超过工程范围');
  return tick;
}

export function toTick(project: Project, value: TimeInput): number {
  return Math.round(calculatedTick(project, value));
}

export function durationTicks(project: Project, value: TimeInput, start: number, startInput?: TimeInput): number {
  if (typeof value !== 'object' || 'tick' in value) return toTick(project, value);
  // Round the two musical endpoints. Repeated subdivisions then meet on
  // the same ticks even when PPQ cannot express their exact length.
  const roundedStart = Math.round(start);
  let length: number;
  if ('seconds' in value) {
    length = Math.round(createTempoMap(project).musicalTick(value.seconds, start)) - roundedStart;
  } else if (typeof startInput === 'object' && 'beats' in startInput) {
    length = Math.round(beatToTicks(startInput.beats, project.ppq, value.beats)) - roundedStart;
  } else {
    length = Math.round(start - roundedStart + beatToTicks(value.beats, project.ppq)) || 0;
  }
  requireEdit(
    ('seconds' in value ? value.seconds : value.beats) >= 0 &&
      Number.isFinite(length) && length >= 0 && length <= ('seconds' in value ? MAX_PROJECT_TICK - roundedStart : MAX_PROJECT_TICK),
    'VALIDATION_FAILED',
    '时间超过工程范围',
  );
  return length;
}

export function position(meter: MeterMap, tick: number) {
  const { bar, beat, beatStart } = meter.at(tick);
  return { tick, bbt: [bar, beat, tick - beatStart].join(':') };
}
