import { requireEdit } from '../session/origin';
import { createTempoMap } from '../time';
import type { FlatNote, Project } from '../types';

interface GameTickRow {
  id: string;
  regionId: string;
  trackId: string;
  patternId: string;
  midi: number;
  localTick: number;
  absoluteTick: number;
  gameTick: number;
  notesAtGameTick: number;
  distinctOnsetsAtGameTick: number;
}

export function gameTickPage(
  project: Project,
  notes: readonly FlatNote[],
  range: { start: number; end: number } | undefined,
  { targetTps, trackId, collisionsOnly, page = 0, limit = 2000 }: {
    targetTps: number;
    trackId?: string;
    collisionsOnly?: boolean;
    page?: number;
    limit?: number;
  },
) {
  const tempo = createTempoMap(project);
  const offset = page * limit;
  const items: GameTickRow[] = [];
  let total = 0;
  let sharedGameTicks = 0;
  let collisionGameTicks = 0;
  let gameTick = -1;
  let lastOnset = -1;
  let notesAtGameTick = 0;
  let distinctOnsetsAtGameTick = 0;
  let firstItemInBucket = 0;

  function finishBucket() {
    if (notesAtGameTick > 1) sharedGameTicks++;
    const collision = distinctOnsetsAtGameTick > 1;
    if (collision) collisionGameTicks++;
    if (collisionsOnly && !collision) {
      items.length = firstItemInBucket;
    } else {
      total += notesAtGameTick;
      for (let i = firstItemInBucket; i < items.length; i++) {
        items[i].notesAtGameTick = notesAtGameTick;
        items[i].distinctOnsetsAtGameTick = distinctOnsetsAtGameTick;
      }
    }
  }

  let first = 0;
  if (range) {
    let upper = notes.length;
    while (first < upper) {
      const middle = Math.floor((first + upper) / 2);
      if (notes[middle].absoluteTick < range.start) first = middle + 1;
      else upper = middle;
    }
  }

  // Score occurrences arrive in onset order. A monotone clock keeps every
  // game-tick bucket contiguous so only the current bucket and page need storage.
  for (let i = first; i < notes.length; i++) {
    const note = notes[i];
    if (range && note.absoluteTick >= range.end) break;
    if (trackId && note.trackId !== trackId) continue;
    if (note.absoluteTick !== lastOnset) {
      let projected: number;
      try {
        projected = tempo.gameTick(note.absoluteTick, targetTps);
      } catch (error) {
        if (error instanceof RangeError) {
          requireEdit(false, 'LIMIT_EXCEEDED', '换算后的游戏刻超出安全整数范围');
        }
        throw error;
      }
      if (projected !== gameTick) {
        finishBucket();
        gameTick = projected;
        firstItemInBucket = items.length;
        notesAtGameTick = 0;
        distinctOnsetsAtGameTick = 0;
      }
      lastOnset = note.absoluteTick;
      distinctOnsetsAtGameTick++;
    }
    const index = total + notesAtGameTick++;
    if (index < offset || index >= offset + limit) continue;
    items.push({
      id: note.id,
      regionId: note.regionId,
      trackId: note.trackId,
      patternId: note.patternId,
      midi: note.midi,
      localTick: note.tick,
      absoluteTick: note.absoluteTick,
      gameTick,
      notesAtGameTick: 0,
      distinctOnsetsAtGameTick: 0,
    });
  }
  finishBucket();

  return {
    targetTps,
    rounding: 'nearest' as const,
    page,
    limit,
    total,
    items,
    nextPage: offset + limit < total ? page + 1 : null,
    collisionGameTicks,
    sharedGameTicks,
  };
}
