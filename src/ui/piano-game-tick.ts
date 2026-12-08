import type { ActivityEntry, GamePoint } from '../agent/activity-types';
import type { TempoMap } from '../core/time';
import type { Region } from '../core/types';

type TickRange = { start: number; end: number };
type SourceSpan = { local: TickRange; origin: number };
export type PianoGameInspection = {
  targetTps: number; points: GamePoint[]; spans: SourceSpan[]; collisionGameTicks: number;
};

/** Each displayed source tick maps to a single chronological occurrence. */
export function pianoSourceSpans(range: TickRange, region: Region | undefined, period: number): SourceSpan[] {
  if (!region) return range.end > range.start ? [{ local: range, origin: 0 }] : [];
  const start = Math.max(range.start, region.start), end = Math.min(range.end, region.start + region.length);
  if (start >= end) return [];
  const absoluteOrigin = region.start - region.offset;
  if (!region.loop || period < 1) return [{ local: { start: start - absoluteOrigin, end: end - absoluteOrigin }, origin: absoluteOrigin }];
  const origin = absoluteOrigin + Math.floor((start - absoluteOrigin) / period) * period;
  const finish = Math.min(end, start + period), wrap = origin + period;
  const spans = [{ local: { start: start - origin, end: Math.min(finish, wrap) - origin }, origin }];
  if (finish > wrap) spans.push({ local: { start: 0, end: finish - wrap }, origin: wrap });
  return spans;
}

export function planPianoGameInspection(entry: ActivityEntry, patternId: string, trackId: string, period: number, region?: Region, requestedPoint?: GamePoint): PianoGameInspection | undefined {
  const game = entry.game;
  if (!game || !Number.isFinite(game.targetTps) || game.targetTps <= 0) return;
  if (entry.trackId && entry.trackId !== trackId) return;
  const points = game.points.filter(point => point.patternId === patternId && point.trackId === trackId && (!region || point.regionId === region.id));
  const requested = requestedPoint && points.find(point => point.id === requestedPoint.id
    && point.regionId === requestedPoint.regionId && point.absoluteTick === requestedPoint.absoluteTick);
  const anchor = requested ?? points.find(point => point.distinctOnsetsAtGameTick > 1) ?? points[0];
  const rangeStart = Math.max(0, region?.start ?? 0, entry.range?.start ?? 0);
  const passStart = region?.loop && anchor && period > 0
    ? region.start + Math.floor((anchor.absoluteTick - region.start) / period) * period
    : rangeStart;
  const start = Math.max(rangeStart, passStart);
  const range = { start, end: entry.range?.end ?? (region ? region.start + region.length : period) };
  const spans = pianoSourceSpans(range, region, period);
  return {
    targetTps: game.targetTps, collisionGameTicks: game.collisionGameTicks, spans,
    points: points.filter(point => spans.some(span => point.absoluteTick >= span.local.start + span.origin && point.absoluteTick < span.local.end + span.origin)),
  };
}

export function pianoGameRulerMarks(inspection: PianoGameInspection, tempo: TempoMap, visible: TickRange, pixelsPerTick: number) {
  const marks: { tick: number; gameTick: number }[] = [];
  for (const { local, origin } of inspection.spans) {
    const start = Math.max(local.start, visible.start), end = Math.min(local.end, visible.end);
    if (start >= end) continue;
    const first = Math.max(0, Math.floor(tempo.seconds(origin + start) * inspection.targetTps));
    const last = Math.ceil(tempo.seconds(origin + end) * inspection.targetTps);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) continue;
    const pixelWidth = (end - start) * pixelsPerTick;
    const gap = Math.max(1, Math.ceil((last - first + 1) / Math.max(1, Math.floor(pixelWidth / 7))));
    const step = gap === 1 ? 1 : 10 ** Math.ceil(Math.log10(gap));
    for (let gameTick = Math.ceil(first / step) * step; gameTick <= last; gameTick += step) {
      const tick = tempo.tick(gameTick / inspection.targetTps) - origin;
      if (tick >= start - 1e-6 && tick < end) marks.push({ tick: Math.max(start, tick), gameTick });
      if (gameTick >= Number.MAX_SAFE_INTEGER - step) break;
    }
  }
  return marks.sort((left, right) => left.tick - right.tick);
}

export function pianoGameMarkerGroups(inspection: PianoGameInspection, tempo: TempoMap | undefined, xAt: (tick: number) => number, left: number, right: number) {
  const markers: { x: number; point: GamePoint; collision: boolean }[] = [];
  for (const point of inspection.points) {
    const origin = point.absoluteTick - point.localTick;
    const projected = tempo ? tempo.tick(point.gameTick / inspection.targetTps) - origin : point.localTick;
    const x = xAt(projected);
    // The nearest timing bucket may fall just outside the source playback edge.
    const onsetX = xAt(point.localTick);
    const markerX = x >= left && x <= right ? x : onsetX;
    if (markerX < left || markerX > right) continue;
    markers.push({ x: markerX, point, collision: point.distinctOnsetsAtGameTick > 1 });
  }
  const groups: { x: number; points: GamePoint[]; collision: boolean }[] = [];
  for (const marker of markers.sort((a, b) => a.x - b.x)) {
    const last = groups.at(-1);
    if (last && marker.x - last.x < 14) {
      last.points.push(marker.point);
      if (!last.collision && marker.collision) last.x = marker.x;
      last.collision ||= marker.collision;
    } else groups.push({ x: marker.x, points: [marker.point], collision: marker.collision });
  }
  return groups;
}
