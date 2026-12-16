/** The values passed here already include all source and effect processing.
 * Layout never guesses the dry/echo relationship by pitch or track name. */
export interface WireNote {
  tick: number; key: number; velocity: number; pan: number; pitch: number; instrument: number;
}
export interface WireLayer {
  name: string; notes: WireNote[]; volume?: number; pan?: number;
}

type Stack = { columns: Map<number, number>; lanes: WireLayer[] };

/** Move a shared wet mix to OpenNBS layer controls only when reversible.
 * https://noteblock.studio/nbs: effective velocity=L*N/100. At center the
 * note pan is used; elsewhere effective pan=(L+N)/2. A centered note can
 * represent only 50..150 using the layer alone. Don't clamp wider pans.
 * Mixed expressions and zero-velocity onsets remain literal note values. */
function liftCommonWetMix(lane: WireLayer) {
  const { velocity, pan } = lane.notes[0];
  if (velocity > 0 && velocity < 100 && lane.notes.every(n => n.velocity === velocity)) {
    lane.volume = velocity;
    for (const note of lane.notes) note.velocity = 100;
  }
  if (pan !== 100 && pan >= 50 && pan <= 150 && lane.notes.every(n => n.pan === pan)) {
    lane.pan = 2 * pan - 100;
    for (const note of lane.notes) note.pan = 100;
  }
}

/** One stack per real tap; one physical layer per simultaneous note at
 * that tap. Input cells are already quantized, including sub-grid ties. */
export function nbsTrackLayers(trackName: string, separate: boolean, capacity: number) {
  const stacks = new Map<number, Stack>();
  let count = 0;
  function add(note: WireNote, tap = 0) {
    const group = separate ? tap : 0;
    let stack = stacks.get(group);
    if (!stack) {
      stack = { columns: new Map(), lanes: [] };
      stacks.set(group, stack);
    }
    const index = stack.columns.get(note.tick) ?? 0;
    stack.columns.set(note.tick, index + 1);
    let row = stack.lanes[index];
    if (!row) {
      if (++count > capacity) throw new Error('导出超过 NBS 层数范围（最多 32767 层）。请减少回声、关闭回声分层或拆分工程。');
      const suffix = index ? ` [${index + 1}]` : '';
      const prefix = group ? `Echo ${group}` : 'Dry';
      const name = separate ? `${prefix}${suffix} - ${trackName}` : trackName + suffix;
      row = { name, notes: [] };
      stack.lanes.push(row);
    }
    row.notes.push(note);
  }
  function finish() {
    if (!count) return [{ name: trackName, notes: [] }];
    const result: WireLayer[] = [];
    for (const [tap, stack] of [...stacks].sort(([a], [b]) => a - b)) {
      for (const lane of stack.lanes) {
        if (tap) liftCommonWetMix(lane);
        result.push(lane);
      }
    }
    return result;
  }
  return { add, finish };
}
