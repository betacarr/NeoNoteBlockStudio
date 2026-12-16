import { TRACK_COLORS } from './instruments';
import type { Project } from './types';

const NAME = 'Tempo Changer';

/** The importer retains each physical row for editing. A pure first-row tempo
 * lane therefore appears as an empty region (its events live in project.tempos).
 * Reuse that one slot on export only when the provenance and live objects both
 * match our neutral scaffold. Never infer this from a name or inaudibility. */
export function canReuseTempoRow(p: Project): boolean {
  const meta = p.provenance?.kind === 'nbs' ? p.provenance.metadata : undefined;
  if (!meta || !Array.isArray(meta.layers) || !Array.isArray(meta.layerMapping)
      || meta.layers.length !== meta.layerMapping.length || meta.layers.length > 32767
      || !Array.isArray(meta.functionalEvents) || !meta.functionalEvents.length || meta.functionalEvents.length > 32767
      || !Array.isArray(meta.custom) || !meta.custom.length || meta.custom.length > 255
      || typeof meta.builtinCount !== 'number' || !Number.isInteger(meta.builtinCount)
      || typeof meta.declaredLength !== 'number' || !Number.isInteger(meta.declaredLength) || meta.declaredLength < 1 || meta.declaredLength > 32767) return false;
  const grid = meta.importGrid === undefined ? 4 : meta.importGrid;
  if (grid !== 4 && grid !== 8 && grid !== 12) return false;
  const preset = meta.custom.at(-1), layer = meta.layers[0], map = meta.layerMapping[0];
  if (preset?.name !== NAME || preset.soundFile !== '' || preset.key !== 39 || preset.pressKey !== 0
      || layer?.name !== NAME || layer.locked !== false || layer.solo !== false || layer.volume !== 100 || layer.pan !== 100
      || map?.layer !== 0 || map.name !== NAME || !Array.isArray(map.noteIds) || map.noteIds.length) return false;
  if (meta.layerMapping.some((row,i)=>i && (!row || row.trackId===map.trackId || row.regionId===map.regionId || row.patternId===map.patternId))) return false;
  let previous = -1;
  for (const n of meta.functionalEvents) {
    if (n?.layer !== 0 || n.instrument !== meta.builtinCount + meta.custom.length - 1 || n.key !== 39
        || n.velocity !== 100 || n.pan !== 100 || !Number.isInteger(n.detune) || n.detune < 4 || n.detune > 10000
        || !Number.isInteger(n.tick) || n.tick <= previous || n.tick >= meta.declaredLength || (previous === -1 && n.tick !== 0)) return false;
    previous = n.tick;
  }
  const t = p.tracks[0];
  if (!t || map.trackId !== t.id || t.name !== NAME || t.color !== TRACK_COLORS[0] || t.instrumentId !== 'harp'
      || t.volume !== 1 || t.pan !== 0 || t.muted || t.solo || t.locked || t.delay || t.drumPresetId || t.monitor || t.kind || t.parentTrackId || t.audioGroup
      || t.midiChannel !== undefined || t.sourceMidiTrack !== undefined || t.sourceProgram !== undefined
      || p.arrangementTrackGroups?.some(g=>g.trackIds.includes(t.id))) return false;
  const pattern = p.patterns.find(x=>x.id===map.patternId), region = p.regions.find(x=>x.id===map.regionId);
  if (!pattern || !region || region.trackId !== t.id || region.patternId !== pattern.id || pattern.notes.length
      || pattern.midiEvents?.length || pattern.name !== NAME || pattern.length !== meta.declaredLength * (p.ppq / grid)
      || region.name !== undefined || region.color !== undefined || region.muted || region.loop || region.start !== 0 || region.offset !== 0
      || region.chords?.length || region.midiEndExclusive || region.length !== pattern.length) return false;
  // A region cannot be an untouched placeholder if it was copied/shared.
  return !p.regions.some(r=>r !== region && (r.trackId === t.id || r.patternId === pattern.id));
}
