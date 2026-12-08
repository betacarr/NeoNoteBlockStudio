import type { Note } from '../core/types';

export const PIANO_DRAW_FEEDBACK_MS = 100;
export const PIANO_PASTE_FEEDBACK_MS = 120;

interface PianoPasteBounds {
  start: number;
  end: number;
  lastOnset: number;
  low: number;
  high: number;
}

export type PianoEditAction = { kind: 'delete'; ids: ReadonlySet<string> }
  | { kind: 'paste'; bounds: PianoPasteBounds };

export interface PianoEditFeedback {
  notes: readonly Note[];
  viewKey: string;
  action: PianoEditAction;
}

/** Keep one outline even for a paste with many notes. */
export function pianoPasteBounds(notes: readonly Note[]): PianoPasteBounds {
  const bounds = { start: Infinity, end: -Infinity, lastOnset: -Infinity, low: 127, high: 0 };
  for (const note of notes) {
    bounds.start = Math.min(bounds.start, note.tick);
    bounds.end = Math.max(bounds.end, note.tick + note.duration);
    bounds.lastOnset = Math.max(bounds.lastOnset, note.tick);
    bounds.low = Math.min(bounds.low, note.midi);
    bounds.high = Math.max(bounds.high, note.midi);
  }
  return bounds;
}
