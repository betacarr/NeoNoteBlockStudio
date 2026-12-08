import type { FlatNote, Project, StoredMidiEvent, Track } from '../../../core/types';

type Changes = Map<number, { order: number; value: number }[]>;
const cache = new WeakMap<Project, { ports: Changes; programs: Changes }>();

function append(changes: Changes, lane: number, order: number, value: number) {
  const entries = changes.get(lane);
  if (entries) entries.push({ order, value });
  else changes.set(lane, [{ order, value }]);
}

function valueAt(changes: Changes, lane: number, order: number) {
  const entries = changes.get(lane);
  if (!entries) return 0;
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (entries[middle].order <= order) low = middle + 1;
    else high = middle;
  }
  return entries[low - 1]?.value ?? 0;
}

// Earlier NBSX files kept original event order and port routing, without storing a patch on each note.
export function legacyMidiProgram(project: Project, track: Track, note: FlatNote) {
  if (!project.midi || !note.midiSource || track.midiChannel === undefined || track.sourceMidiTrack === undefined)
    return undefined;
  let index = cache.get(project);
  if (!index) {
    const events: StoredMidiEvent[] = [];
    const collect = (source: StoredMidiEvent[]) => {
      for (const item of source)
        if (item.event.type === 'portPrefix' || item.event.type === 'programChange') events.push(item);
    };
    collect(project.midi.conductor);
    for (const pattern of project.patterns) if (pattern.midiEvents) collect(pattern.midiEvents);
    events.sort((a, b) => a.order - b.order);
    const ports: Changes = new Map();
    const programs: Changes = new Map();
    for (const { event, order, sourceTrack = 0 } of events) {
      if (event.type === 'portPrefix') append(ports, sourceTrack, order, event.port);
      if (event.type === 'programChange')
        append(programs, valueAt(ports, sourceTrack, order) * 16 + event.channel, order, event.programNumber);
    }
    index = { ports, programs };
    cache.set(project, index);
  }
  const order = note.midiSource.onOrder;
  const port = valueAt(index.ports, track.sourceMidiTrack, order);
  return valueAt(index.programs, port * 16 + track.midiChannel, order);
}
