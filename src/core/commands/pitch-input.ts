import { num, str, union } from './schema';
import { requireEdit } from '../session/origin';
export const pitchInput = union(num(0, 127, true), str(6));
export function toMidi(input: number | string) {
  if (typeof input === 'number') return input;
  const m = /^([A-G])([#b]?)(-?\d+)$/i.exec(input);
  requireEdit(m, 'VALIDATION_FAILED', '音高应为 MIDI 编号或 C#4 等音名');
  const pitch =
    (+m[3] + 1) * 12 +
    [9, 11, 0, 2, 4, 5, 7][m[1].toUpperCase().charCodeAt(0) - 65] +
    (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  requireEdit(pitch >= 0 && pitch <= 127, 'VALIDATION_FAILED', '音高超出 MIDI 范围');
  return pitch;
}
