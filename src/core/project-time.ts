import { isDraft, original } from 'immer';
import { migrateChordTicks } from './chord-track';
import { MAX_PROJECT_TICK } from './expansion';
import type { Project, Region } from './types';

export const isTickInRange = (value: unknown, minimum = 0, maximum = MAX_PROJECT_TICK): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;

/** Keep invalid inputs available for the caller's range validation. */
export const roundTick = (value: number) => isTickInRange(value) ? Math.round(value) : value;

/** Round an interval by its endpoints. Positive spans keep at least one tick. */
export function roundTickSpan(start: number, length: number): number {
  if (!isTickInRange(start) || !isTickInRange(length) || Number.isInteger(length)) return length;
  return Math.max(1, Math.round(start + length) - Math.round(start));
}

function requireTick(value: unknown, minimum = 0, maximum = MAX_PROJECT_TICK): asserts value is number {
  if (!isTickInRange(value, minimum, maximum)) throw new RangeError('工程 tick 超出有效范围。');
}

function roundField<K extends string>(item: Record<K, number>, key: K, minimum = 0) {
  requireTick(item[key], minimum);
  const tick = Math.round(item[key]);
  if (tick !== item[key]) item[key] = tick;
}

/** Mutate only musical tick fields. Pass the prior snapshot to skip unchanged collections. */
export function normalizeProjectTicks(project: Project, previous?: Project) {
  const source = isDraft(project) ? original(project)! : project;
  if (source.ppq !== previous?.ppq && (!Number.isInteger(source.ppq) || source.ppq < 1 || source.ppq > 32767)) throw new RangeError('工程时间分辨率无效。');
  if (source.tempos !== previous?.tempos) for (const tempo of project.tempos) roundField(tempo, 'tick');
  if (source.timeSignatures !== previous?.timeSignatures) for (const signature of project.timeSignatures) roundField(signature, 'tick');
  if (source.markers !== previous?.markers) for (const marker of project.markers ?? []) roundField(marker, 'tick');
  if (source.audioClips !== previous?.audioClips) for (const clip of project.audioClips ?? []) roundField(clip, 'start');
  if (source.reference !== previous?.reference && project.reference) roundField(project.reference, 'startTick');
  if (source.cycle !== previous?.cycle && project.cycle) {
    const { start, end } = project.cycle;
    requireTick(start, 0, MAX_PROJECT_TICK - 1);
    requireTick(end, 1);
    if (end - start < 1) throw new RangeError('工程循环范围至少需要一个 tick。');
    project.cycle.start = Math.round(start);
    project.cycle.end = Math.max(project.cycle.start + 1, Math.round(end));
  }
  if (source.sections !== previous?.sections) for (const section of project.sections ?? []) {
    requireTick(section.length, 1, MAX_PROJECT_TICK - section.start);
    section.length = roundTickSpan(section.start, section.length);
    roundField(section, 'start');
  }
  if (source.midi?.conductor !== previous?.midi?.conductor) for (const event of project.midi?.conductor ?? []) roundField(event, 'tick');
  if (source.patterns !== previous?.patterns) {
    const originals = new Map(previous?.patterns.map(pattern => [pattern.id, pattern]));
    for (const [index, candidate] of source.patterns.entries()) {
      const prior = originals.get(candidate.id);
      if (candidate === prior) continue;
      const pattern = project.patterns[index];
      roundField(pattern, 'length', 1);
      if (candidate.notes !== prior?.notes) for (const [noteIndex, note] of candidate.notes.entries()) {
        requireTick(note.tick);
        requireTick(note.duration);
        if (Number.isInteger(note.tick) && Number.isInteger(note.duration)) continue;
        const target = pattern.notes[noteIndex];
        target.duration = roundTickSpan(note.tick, note.duration);
        roundField(target, 'tick');
      }
      if (candidate.midiEvents !== prior?.midiEvents) for (const event of pattern.midiEvents ?? []) roundField(event, 'tick');
    }
  }
  if (source.regions !== previous?.regions) for (const region of project.regions) {
    requireTick(region.length, 1);
    region.length = roundTickSpan(region.start, region.length);
    roundField(region, 'start');
    roundField(region, 'offset');
  }
}

const fractional = (tick: number) => !Number.isInteger(tick);

/** Find the last onset inside the old source window without expanding a region. */
function lastInWindow(onsets: number[], region: Region, inclusive: boolean): number | undefined {
  let low = 0, high = onsets.length;
  while (low < high) {
    const middle = (low + high) >>> 1, local = onsets[middle] - region.offset;
    if (local < region.length || inclusive && local === region.length) low = middle + 1;
    else high = middle;
  }
  const onset = onsets[low - 1];
  return onset >= region.offset ? onset : undefined;
}

/** Only the legacy reader uses this migration. It keeps PPQ and region links. */
export function migrateProjectTicks(project: Project): boolean {
  const migratedChords = migrateChordTicks(project);
  const fractionalPatterns = project.patterns.filter(pattern =>
    fractional(pattern.length) || pattern.notes.some(note => fractional(note.tick) || fractional(note.duration))
    || pattern.midiEvents?.some(event => fractional(event.tick)));
  const fractionalRegions = project.regions.filter(region => [region.start, region.length, region.offset].some(fractional));
  const changed = fractionalPatterns.length || fractionalRegions.length || project.tempos.some(event => fractional(event.tick))
    || project.timeSignatures.some(event => fractional(event.tick)) || project.markers?.some(marker => fractional(marker.tick))
    || project.sections?.some(section => fractional(section.start) || fractional(section.length))
    || project.audioClips?.some(clip => fractional(clip.start)) || project.midi?.conductor.some(event => fractional(event.tick))
    || project.reference && fractional(project.reference.startTick)
    || project.cycle && (fractional(project.cycle.start) || fractional(project.cycle.end));
  if (!changed) return migratedChords;

  const affectedPatternIds = new Set(fractionalPatterns.map(pattern => pattern.id));
  const affectedRegionIds = new Set(fractionalRegions.map(region => region.id));
  const patterns = new Map(project.patterns.map(pattern => [pattern.id, pattern]));
  const onsets = new Map<string, { notes: number[]; messages: number[] }>();
  const minimumLengths = new Map<Region, number>();
  const loopOffsets = new Map<Region, number>();
  for (const region of project.regions) {
    if (!affectedRegionIds.has(region.id) && !affectedPatternIds.has(region.patternId)) continue;
    const pattern = patterns.get(region.patternId)!;
    if (region.loop) {
      if (fractional(pattern.length)) {
        // Keep the original cycle and source phase at the left edge instead
        // of accumulating the period's rounding error across skipped cycles.
        const cycle = Math.floor(region.offset / pattern.length);
        const offset = cycle * roundTick(pattern.length) + roundTick(Math.max(0, region.offset - cycle * pattern.length));
        if (isTickInRange(offset)) loopOffsets.set(region, offset);
      }
      continue;
    }
    let ticks = onsets.get(pattern.id);
    if (!ticks) {
      const sortedTicks = (events: { tick: number }[]) => events.map(event => event.tick).sort((a, b) => a - b);
      ticks = { notes: sortedTicks(pattern.notes), messages: sortedTicks(pattern.midiEvents ?? []) };
      onsets.set(pattern.id, ticks);
    }
    const offset = roundTick(region.offset), inclusive = !region.midiEndExclusive;
    const note = lastInWindow(ticks.notes, region, false), message = lastInWindow(ticks.messages, region, inclusive);
    // A rounded onset can land on the new exclusive end of the window.
    const noteLength = note === undefined ? 0 : roundTick(note) - offset + 1;
    const messageLength = message === undefined ? 0 : roundTick(message) - offset + Number(!inclusive);
    minimumLengths.set(region, Math.min(MAX_PROJECT_TICK, Math.max(noteLength, messageLength)));
  }

  // Stable ordering preserves the last effective change when ticks coalesce.
  if (project.tempos.some(event => fractional(event.tick))) project.tempos.sort((a, b) => a.tick - b.tick);
  if (project.timeSignatures.some(event => fractional(event.tick))) project.timeSignatures.sort((a, b) => a.tick - b.tick);
  normalizeProjectTicks(project);
  for (const [region, length] of minimumLengths) region.length = Math.max(region.length, length);
  for (const [region, offset] of loopOffsets) region.offset = offset;
  return true;
}
