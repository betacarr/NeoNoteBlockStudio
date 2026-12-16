import { canvasTokens } from './canvas-tokens';
import type { ActivityEntry, MotionLevel, NoteChange } from '../agent/activity-types';
import type { Note, Region } from '../core/types';
import type { MeterMap } from '../core/meter';
import { beatToTicks, type TempoMap } from '../core/time';
import { pianoSourceSpans } from './piano-game-tick';

export type TickRange = { start: number; end: number };
type Bounds = TickRange & { low: number; high: number };
type Rect = { x: number; y: number; width: number; height: number };
type NotePlacement = Pick<Note, 'midi' | 'tick' | 'duration'>;
type Geometry = {
  left: number; right: number; top: number; bottom: number;
  x: (tick: number) => number;
  visibleTicks: TickRange;
  rect: (note: NotePlacement) => Rect;
};
export type PianoAgentPlan = {
  changes: Map<string, NoteChange>;
  ids: ReadonlySet<string>;
  count: number;
  tier: 0 | 1 | 2 | 3;
  bounds?: Bounds;
  ranges: TickRange[];
  preview: boolean;
  quantize: boolean;
  quantizeStep?: number;
};
type Frame = { move: number; fade: number; scan: number; active: boolean; animate: boolean };
const ink = () => canvasTokens()['fg-primary'];
const added = () => canvasTokens().accent;
const removed = () => canvasTokens()['state-danger'];
const mono = '10px Consolas, monospace';

export function planPianoAgentActivity(entry: ActivityEntry, patternId: string, trackId: string, period: number, region?: Region, meter?: MeterMap, tempo?: TempoMap): PianoAgentPlan | undefined {
  if (entry.status !== 'success' && entry.status !== 'preview') return;
  const changes = entry.changes?.filter(change => change.patternId === patternId && (change.before || change.after)) ?? [];
  const ranges = entry.category === 'query' && entry.command !== 'query.gameTicks' && entry.range
    && (!entry.trackId || entry.trackId === trackId) && (!entry.regionId || entry.regionId === region?.id)
    && (!entry.patternId || entry.patternId === patternId)
    ? entry.command === 'query.pattern' ? [entry.range] : pianoSourceSpans(entry.range, region, period).map(span => span.local)
    : [];
  if (changes.length === 0 && ranges.length === 0) return;
  const total = entry.counts ? entry.counts.added + entry.counts.removed + entry.counts.edited : changes.length;
  // A multi-pattern batch still provides detail for a small, fully captured source.
  const count = entry.changes && total > entry.changes.length ? Math.max(total, changes.length) : changes.length;
  const tier = count <= 32 ? 0 : count <= 256 ? 1 : count <= 2000 ? 2 : 3;
  const limit = [32, 96, 32, 0][tier];
  const ordered = limit && changes.length > limit
    ? changes.slice().sort((a, b) => (a.after ?? a.before)!.tick - (b.after ?? b.before)!.tick)
    : changes;
  const detail = new Map<string, NoteChange>();
  const samples = Math.min(ordered.length, limit);
  for (let i = 0; i < samples; i++) {
    const change = ordered[Math.floor(i * ordered.length / samples)];
    detail.set((change.after ?? change.before)!.id, change);
  }
  let bounds: Bounds | undefined;
  for (const change of changes) {
    for (const note of [change.before, change.after]) {
      if (!note) continue;
      if (!bounds) bounds = { start: note.tick, end: note.tick + note.duration, low: note.midi, high: note.midi };
      else {
        bounds.start = Math.min(bounds.start, note.tick);
        bounds.end = Math.max(bounds.end, note.tick + note.duration);
        bounds.low = Math.min(bounds.low, note.midi);
        bounds.high = Math.max(bounds.high, note.midi);
      }
    }
  }
  return {
    changes: detail, ids: new Set(detail.keys()), count, tier, bounds, ranges, preview: entry.status === 'preview',
    quantize: entry.command === 'note.quantize' || !!entry.steps?.some(step => step.command === 'note.quantize' && !step.failed),
    quantizeStep: entry.command === 'note.quantize' ? quantizeStep(entry.args, meter, tempo) : undefined,
  };
}

function quantizeStep(args: unknown, meter?: MeterMap, tempo?: TempoMap) {
  if (!args || typeof args !== 'object' || !('step' in args)) return;
  const input = args.step;
  let tick: number | undefined;
  if (typeof input === 'number') tick = input;
  else if (typeof input === 'string' && meter) {
    const parts = input.split(':').map(Number);
    if (parts.length === 3 && parts.every(Number.isSafeInteger)) tick = meter.tickAt(parts[0], parts[1], parts[2]);
  } else if (input && typeof input === 'object') {
    if ('tick' in input && typeof input.tick === 'number') tick = input.tick;
    else if ('beats' in input && typeof input.beats === 'number' && meter) tick = beatToTicks(input.beats, meter.ppq);
    else if ('seconds' in input && typeof input.seconds === 'number' && tempo) tick = tempo.musicalTick(input.seconds);
  }
  return tick !== undefined && Number.isFinite(tick) && tick > 0 ? Math.max(1, tick) : undefined;
}

export function pianoAgentDuration(plan: PianoAgentPlan, motion: MotionLevel, reduced: boolean) {
  if (plan.preview) return 6500;
  if (reduced || motion === 'off') return 850;
  return motion === 'full' ? 860 : 680;
}

export function pianoAgentFrame(plan: PianoAgentPlan, elapsed: number, motion: MotionLevel, reduced: boolean): Frame {
  const duration = pianoAgentDuration(plan, motion, reduced);
  const active = elapsed < duration;
  const animate = active && !plan.preview && !reduced && motion !== 'off';
  if (!animate) return { move: 1, fade: active ? 1 : 0, scan: 1, active, animate };
  const progress = Math.min(1, elapsed / (motion === 'full' ? 460 : 350));
  return {
    move: 1 - (1 - progress) ** 3,
    fade: (1 - Math.min(1, Math.max(0, (elapsed - duration * .44) / (duration * .56)))) ** 1.4,
    scan: Math.min(1, elapsed / (duration * .75)),
    active, animate,
  };
}

export function pianoAgentNote(note: Note, change: NoteChange | undefined, progress: number): Note {
  const before = change?.before, after = change?.after;
  if (!before || !after || progress >= 1 || !pianoAgentMatches(note, after)) return note;
  const lerp = (start: number, end: number) => start + (end - start) * progress;
  return { ...note, tick: lerp(before.tick, note.tick), midi: lerp(before.midi, note.midi),
    duration: lerp(before.duration, note.duration), velocity: lerp(before.velocity, note.velocity) };
}

export function pianoAgentMatches(note: Note, snapshot: Note): boolean {
  return note.tick === snapshot.tick && note.midi === snapshot.midi && note.duration === snapshot.duration && note.velocity === snapshot.velocity;
}

function visible(rect: Rect, geometry: Geometry) {
  return rect.x + rect.width >= geometry.left && rect.x <= geometry.right
    && rect.y + rect.height >= geometry.top && rect.y <= geometry.bottom;
}

function outline(context: CanvasRenderingContext2D, rect: Rect, color: string, opacity: number) {
  context.globalAlpha = opacity;
  context.strokeStyle = color;
  // Stroke only the geometry edges. Full viewport clipping is owned by PianoRoll.
  context.strokeRect(rect.x + 1.5, rect.y + 1.5, Math.max(1, rect.width - 3), Math.max(1, rect.height - 1));
}

function deltaLabel(before: Note, after: Note) {
  const delta = (value: number) => value > 0 ? `+${value}` : String(value);
  const tick = after.tick - before.tick, pitch = after.midi - before.midi, length = after.duration - before.duration;
  const velocity = Math.round((after.velocity - before.velocity) * 100);
  return [tick && `${delta(tick)} tick`, pitch && `${delta(pitch)} 半音`,
    length && `时值 ${delta(length)}`, velocity && `力度 ${delta(velocity)}%`].filter(Boolean).join(' · ');
}

export function paintPianoAgentUnderlay(context: CanvasRenderingContext2D, plan: PianoAgentPlan, frame: Frame, geometry: Geometry) {
  if (!frame.active || (!plan.ranges.length && !plan.quantizeStep)) return;
  context.save();
  for (const range of plan.ranges) {
    const start = geometry.x(range.start), end = geometry.x(range.end);
    const left = Math.max(geometry.left, start), right = Math.min(geometry.right, end);
    if (right <= left) continue;
    const cursor = left + (right - left) * frame.scan;
    context.fillStyle = ink();
    context.globalAlpha = .055 * frame.fade;
    context.fillRect(left, geometry.top, cursor - left, geometry.bottom - geometry.top);
    context.globalAlpha = .34 * frame.fade;
    if (start >= geometry.left) context.fillRect(start, geometry.top, 1, geometry.bottom - geometry.top);
    if (end <= geometry.right) context.fillRect(end - 1, geometry.top, 1, geometry.bottom - geometry.top);
    if (frame.animate && frame.scan < 1) context.fillRect(cursor, geometry.top, 1, geometry.bottom - geometry.top);
  }
  if (plan.quantizeStep && plan.bounds) {
    const start = Math.max(geometry.visibleTicks.start, plan.bounds.start - plan.quantizeStep);
    const end = Math.min(geometry.visibleTicks.end, plan.bounds.end + plan.quantizeStep);
    const px = geometry.x(plan.quantizeStep) - geometry.x(0);
    const stride = plan.quantizeStep * Math.max(1, Math.ceil(9 / px));
    context.fillStyle = ink();
    context.globalAlpha = .13 * frame.fade;
    for (let index = Math.ceil(start / stride); index * stride <= end; index++) {
      context.fillRect(Math.round(geometry.x(Math.round(index * stride))), geometry.top, 1, geometry.bottom - geometry.top);
    }
  }
  context.restore();
}

export function paintPianoAgentNotes(context: CanvasRenderingContext2D, plan: PianoAgentPlan, frame: Frame, geometry: Geometry, live: ReadonlyMap<string, Note>) {
  if (!frame.active || !plan.bounds) return;
  context.save();
  if (plan.preview) context.setLineDash([4, 3]);
  if (plan.tier) {
    const { start, end, low, high } = plan.bounds;
    const top = geometry.rect({ midi: high, tick: start, duration: 1 });
    const bottom = geometry.rect({ midi: low, tick: start, duration: 1 });
    const span = { x: top.x - 3, y: top.y - 3, width: Math.max(top.width, geometry.x(end) - top.x) + 6, height: bottom.y + bottom.height - top.y + 6 };
    if (visible(span, geometry)) {
      context.fillStyle = ink();
      context.globalAlpha = .04 * frame.fade;
      context.fillRect(span.x, span.y, span.width, span.height);
      outline(context, span, ink(), .52 * frame.fade);
      if (plan.tier >= 2) paintAgentLabel(context, `${plan.count} 个音符`, span, geometry, frame.fade);
    }
  }
  const guides = new Set<number>();
  let labels = 0;
  for (const [id, change] of plan.changes) {
    const { before, after } = change;
    const note = live.get(id);
    if (!plan.preview && (after ? !note || !pianoAgentMatches(note, after) : note)) continue;
    const b = before && geometry.rect(before);
    const a = after && geometry.rect(plan.preview ? after : pianoAgentNote(after, change, frame.move));
    if (b && visible(b, geometry) && (!a || a.x !== b.x || a.y !== b.y || a.width !== b.width || plan.preview)) {
      if (!a && !plan.preview && frame.animate) {
        const inset = (1 - Math.max(0, frame.fade)) * .28;
        context.fillStyle = removed();
        context.globalAlpha = .18 * frame.fade;
        context.fillRect(b.x + b.width * inset + 1, b.y + b.height * inset + 1, b.width * (1 - 2 * inset) - 2, b.height * (1 - 2 * inset));
      }
      outline(context, b, a ? ink() : removed(), (a ? .28 : .8) * frame.fade);
    }
    if (a && visible(a, geometry)) {
      const color = before ? ink() : added();
      if (plan.preview) {
        context.globalAlpha = .13 * frame.fade;
        context.fillStyle = color;
        context.fillRect(a.x + 1, a.y + 1, Math.max(1, a.width - 2), a.height);
      }
      outline(context, a, color, (before ? .82 : .95) * frame.fade);
    }
    if (plan.quantize && after) {
      const x = Math.round(geometry.x(after.tick));
      if (x >= geometry.left && x <= geometry.right && !guides.has(x)) {
        guides.add(x);
        context.fillStyle = ink();
        context.globalAlpha = .2 * frame.fade;
        context.fillRect(x, geometry.top, 1, geometry.bottom - geometry.top);
      }
    }
    if (before && after && a && plan.tier === 0 && plan.count <= 12 && labels < 3 && visible(a, geometry)) {
      const label = deltaLabel(before, after);
      if (label && paintAgentLabel(context, label, a, geometry, frame.fade)) labels++;
    }
  }
  context.restore();
}

function paintAgentLabel(context: CanvasRenderingContext2D, label: string, rect: Rect, geometry: Geometry, fade: number) {
  context.font = mono;
  const width = context.measureText(label).width + 12;
  if (width > geometry.right - geometry.left) return false;
  const x = Math.max(geometry.left + 2, Math.min(Math.max(rect.x, geometry.left), geometry.right - width - 2));
  const y = Math.max(geometry.top + 3, Math.min(geometry.bottom - 17, rect.y - 17));
  context.globalAlpha = .91 * fade;
  context.fillStyle = canvasTokens()['bg-well'];
  context.fillRect(x, y, width, 15);
  context.fillStyle = ink();
  context.fillText(label, x + 6, y + 11);
  return true;
}
