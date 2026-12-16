import type { Pattern, Project, Region, TimeSignature } from './types';

export type MeterProject = Pick<Project, 'ppq' | 'timeSignatures'>;
export interface MeterSegment { tick: number; endTick: number; bar: number; numerator: number; denominator: number; beatTicks: number; barTicks: number }
export interface MusicalPosition { bar: number; beat: number; fraction: number; barStart: number; barEnd: number; beatStart: number; beatEnd: number; beatTicks: number; numerator: number; denominator: number }
export interface GridMark { tick: number; kind: 'bar' | 'beat' | 'division'; bar: number; beat: number; label?: string; signature?: string }
const upperIndex = (values: readonly MeterSegment[], tick: number) => {
  let low = 0, high = values.length;
  while (low < high) { const middle = (low + high) >>> 1; if (values[middle].tick <= tick) low = middle + 1; else high = middle; }
  return Math.max(0, low - 1);
};
// A rounded boundary belongs to the new step. When several musical steps
// share one MIDI tick, use the last such step so BBT never selects an empty beat.
const floorStep = (tick: number, start: number, step: number) =>
  Math.ceil((Math.floor(tick) + 0.5 - start) / step) - 1;
const stride = (pixels: number, minimum: number) => pixels >= minimum ? 1 : 2 ** Math.ceil(Math.log2(minimum / pixels));

export class MeterMap {
  readonly segments: readonly MeterSegment[];
  constructor(readonly ppq: number, signatures: readonly TimeSignature[]) {
    const changes = new Map<number, TimeSignature>(signatures.map(signature => [signature.tick, signature]));
    if (!changes.has(0)) changes.set(0, { tick: 0, numerator: 4, denominator: 4 });
    const segments: MeterSegment[] = [];
    for (const signature of [...changes.values()].sort((a, b) => a.tick - b.tick)) {
      const previous = segments.at(-1);
      if (previous?.numerator === signature.numerator && previous.denominator === signature.denominator) continue;
      const beatTicks = ppq * 4 / signature.denominator;
      let bar = 1;
      if (previous) {
        const offset = floorStep(signature.tick, previous.tick, previous.barTicks);
        const atBarline = signature.tick === Math.round(previous.tick + offset * previous.barTicks);
        bar = previous.bar + offset + (atBarline ? 0 : 1);
        previous.endTick = signature.tick;
      }
      segments.push({ tick: signature.tick, endTick: Infinity, bar, numerator: signature.numerator, denominator: signature.denominator, beatTicks, barTicks: beatTicks * signature.numerator });
    }
    this.segments = segments;
  }
  at(tick: number): MusicalPosition {
    const segment = this.segments[upperIndex(this.segments, tick)];
    const offset = floorStep(tick, segment.tick, segment.barTicks);
    const rawBarStart = segment.tick + offset * segment.barTicks;
    const barStart = Math.round(rawBarStart);
    const barEnd = Math.min(Math.round(segment.tick + (offset + 1) * segment.barTicks), segment.endTick);
    const beat = Math.min(segment.numerator - 1, floorStep(tick, rawBarStart, segment.beatTicks));
    const beatStart = Math.round(rawBarStart + beat * segment.beatTicks);
    const fullBeatEnd = Math.round(rawBarStart + (beat + 1) * segment.beatTicks);
    const beatEnd = Math.min(fullBeatEnd, barEnd);
    const fraction = (tick - beatStart) / (fullBeatEnd - beatStart);
    return { bar: segment.bar + offset, beat: beat + 1, fraction, barStart, barEnd, beatStart, beatEnd, beatTicks: segment.beatTicks, numerator: segment.numerator, denominator: segment.denominator };
  }
  format(tick: number): string {
    const position = this.at(tick);
    return `${position.bar}.${position.beat}.${String(Math.min(99, Math.floor(position.fraction * 100 + 1e-9))).padStart(2, '0')}`;
  }
  private barSegment(bar: number): MeterSegment {
    let low = 0, high = this.segments.length;
    while (low < high) { const middle = (low + high) >>> 1; if (this.segments[middle].bar <= bar) low = middle + 1; else high = middle; }
    return this.segments[Math.max(0, low - 1)];
  }
  barTick(bar: number): number {
    const segment = this.barSegment(bar);
    return Math.round(segment.tick + (bar - segment.bar) * segment.barTicks);
  }
  tickAt(bar: number, beat: number, subtick: number): number | undefined {
    const segment = this.barSegment(bar);
    if (beat < 1 || beat > segment.numerator) return undefined;
    const rawBeatStart = segment.tick + (bar - segment.bar) * segment.barTicks + (beat - 1) * segment.beatTicks;
    const tick = Math.round(rawBeatStart) + subtick;
    if (tick < segment.endTick && (subtick === 0 || tick < Math.round(rawBeatStart + segment.beatTicks))) return tick;
  }
  barSnap(tick: number, mode: 'floor' | 'ceil' | 'nearest' = 'nearest'): number {
    const position = this.at(tick);
    if (mode === 'floor' || tick === position.barStart) return position.barStart;
    if (mode === 'ceil') return position.barEnd;
    return tick - position.barStart < position.barEnd - tick ? position.barStart : position.barEnd;
  }
  /** User-invoked note quantization only. The global snap grid and playhead
   * remain straight. Resolve from each bar's exact origin, not a rounded step
   * accumulator (odd PPQ, shortened bars and meter changes). */
  quantize(tick: number, step: number, strength = 100, swing = 50): number {
    if (!Number.isFinite(strength) || strength < 0 || strength > 100 ||
        !Number.isFinite(swing) || swing < 25 || swing > 75) throw new Error('量化强度或摇摆值超出范围。');
    if (strength === 0 || step <= 0) return tick;
    let target: number;
    if (swing === 50 || step <= 1) {
      target = this.snap(tick, step);
    } else {
      const { bar, barStart, barEnd } = this.at(tick);
      const segment = this.barSegment(bar);
      const origin = segment.tick + (bar - segment.bar) * segment.barTicks;
      const pair = 2 * step;
      const left = origin + Math.max(0, floorStep(tick, origin, pair)) * pair;
      target = Math.max(barStart, Math.round(left));
      for (const raw of [left + pair * swing / 100, left + pair]) {
        const point = Math.min(barEnd, Math.round(raw));
        if (Math.abs(tick - point) <= Math.abs(tick - target)) target = point;
      }
    }
    return strength === 100 ? target : Math.round(tick + (target - tick) * strength / 100);
  }
  snap(tick: number, step: number): number {
    if (step <= 0) return tick;
    if (step <= 1) return Math.round(tick);
    const { bar, barEnd } = this.at(tick);
    const segment = this.barSegment(bar), rawStart = segment.tick + (bar - segment.bar) * segment.barTicks;
    const index = floorStep(tick, rawStart, step);
    const lower = Math.round(rawStart + Math.max(0, index) * step);
    const upper = Math.min(barEnd, Math.round(rawStart + (index + 1) * step));
    return tick - lower < upper - tick ? lower : upper;
  }
  grid(start: number, end: number, pixelsPerTick: number, division = 0): GridMark[] {
    if (!(end > start) || !(pixelsPerTick > 0)) return [];
    const marks = new Map<number, GridMark>(), rank = { division: 0, beat: 1, bar: 2 };
    const add = (tick: number, kind: GridMark['kind'], showLabel = false, signature?: string) => {
      if (tick < Math.max(0, start) || tick > end || marks.size >= 4096) return;
      const previous = marks.get(tick); if (previous && rank[previous.kind] > rank[kind]) return;
      const position = this.at(tick);
      const label = !showLabel ? undefined : kind === 'bar' ? String(position.bar) : `${position.bar}.${position.beat}`;
      marks.set(tick, { tick, kind, bar: position.bar, beat: position.beat, label, signature });
    };
    for (let i = upperIndex(this.segments, Math.max(0, start)); i < this.segments.length; i++) {
      const segment = this.segments[i]; if (segment.tick > end || marks.size >= 4096) break;
      const from = Math.max(0, start, segment.tick), until = Math.min(end, segment.endTick);
      const barPixels = segment.barTicks * pixelsPerTick, labelStride = stride(barPixels, 46);
      let firstBar = Math.max(0, floorStep(from, segment.tick, segment.barTicks));
      const skip = barPixels < 7 ? labelStride : 1;
      if (skip > 1) firstBar += (skip - (segment.bar - 1 + firstBar) % skip) % skip;
      for (let n = firstBar; ; n += skip) {
        const rawStart = segment.tick + n * segment.barTicks;
        const barStart = Math.round(rawStart);
        if (barStart > until || barStart >= segment.endTick || marks.size >= 4096) break;
        const barEnd = Math.min(Math.round(rawStart + segment.barTicks), segment.endTick), bar = segment.bar + n;
        add(barStart, 'bar', (bar - 1) % labelStride === 0);
        if (barPixels < 7) continue;
        const beatStep = segment.beatTicks * stride(segment.beatTicks * pixelsPerTick, 28);
        for (let i = Math.max(1, floorStep(Math.ceil(from) - 1, rawStart, beatStep) + 1); ; i++) {
          const tick = Math.round(rawStart + i * beatStep);
          if (tick >= barEnd || tick > end) break;
          add(tick, 'beat', true);
        }
        if (division > 0) {
          const step = division * stride(division * pixelsPerTick, 7);
          for (let i = Math.max(1, floorStep(Math.ceil(from) - 1, rawStart, step) + 1); ; i++) {
            const tick = Math.round(rawStart + i * step);
            if (tick >= barEnd || tick > end || marks.size >= 4096) break;
            add(tick, 'division');
          }
        }
      }
      if (segment.tick > 0) add(segment.tick, 'bar', true, `${segment.numerator}/${segment.denominator}`);
    }
    return [...marks.values()].sort((a, b) => a.tick - b.tick);
  }
}
export const createMeterMap = (project: MeterProject): MeterMap => new MeterMap(project.ppq, project.timeSignatures);
export const patternOrigin = (region: Region, pattern: Pattern): number => region.start - (region.loop ? region.offset % Math.max(1, pattern.length) : region.offset);
export function patternTickAt(tick: number, region: Region, pattern: Pattern): number {
  const source = Math.max(tick, region.start) - region.start + region.offset;
  return region.loop ? source % Math.max(1, pattern.length) : source;
}
export function grownPatternLength(project: MeterProject, region: Region, pattern: Pattern, required: number): number {
  if (required <= pattern.length) return pattern.length;
  const origin = patternOrigin(region, pattern);
  return Math.max(required, createMeterMap(project).barSnap(origin + required, 'ceil') - origin);
}
export function patternPlayhead(tick: number, region: Region, pattern: Pattern): number {
  if (tick < region.start || tick >= region.start + region.length) return -1;
  return patternTickAt(tick, region, pattern);
}
