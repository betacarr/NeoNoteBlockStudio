import { filterTracks } from './track-filter';
import type { Note, Pattern, Project, Region, Track } from './types';

export interface EditorSelection {
  trackId?: string;
  regionId?: string;
  regionIds?: string[];
  audioClipId?: string;
  audioClipIds?: string[];
  noteIds: string[];
  /** UI-only occurrence ids for a multi-region piano roll; never source ids. */
  multiNoteIds?: string[];
  focus: 'piano' | 'arrangement';
}

export interface ResolvedEditorSelection {
  track: Track | undefined;
  region: Region | undefined;
  pattern: Pattern | undefined;
  notes: Note[];
}

/** Resolve only the explicitly selected clip; a fallback track has no clip target. */
export function resolveEditorSelection(project: Project, selection: Readonly<EditorSelection>): ResolvedEditorSelection {
  const requestedRegion = project.regions.find(region => region.id === selection.regionId);
  let track: Track | undefined;
  let region: Region | undefined;
  if (selection.trackId !== undefined) {
    track = project.tracks.find(item => item.id === selection.trackId);
    if (track && requestedRegion?.trackId === track.id) region = requestedRegion;
  } else if (requestedRegion) {
    track = project.tracks.find(item => item.id === requestedRegion.trackId);
    if (track) region = requestedRegion;
  }
  track ??= project.tracks[0];
  const pattern = region ? project.patterns.find(item => item.id === region.patternId) : undefined;
  const noteIds = new Set(selection.noteIds);
  return { track, region, pattern, notes: pattern?.notes.filter(note => noteIds.has(note.id)) ?? [] };
}

/** Legacy snapshots retain their explicit clip target. An explicit group owns
 * its primary: keep a member primary, otherwise use its first valid member.
 */
export function normalizeEditorSelection(project: Project, selection: Readonly<EditorSelection>): EditorSelection {
  if (selection.audioClipIds?.length) {
    const ids = [...new Set(selection.audioClipIds)].filter(id => project.audioClips?.some(clip => clip.id === id && project.tracks.some(track => track.id === clip.trackId)));
    const primary = project.audioClips?.find(clip => clip.id === (ids.includes(selection.audioClipId ?? '') ? selection.audioClipId : ids[0]));
    return { trackId: primary?.trackId ?? selection.trackId, regionIds: [], noteIds: [], audioClipIds: ids, audioClipId: primary?.id, focus: 'arrangement' };
  }
  if (Object.prototype.hasOwnProperty.call(selection, 'regionIds')) {
    const tracks = new Set(project.tracks.map(track => track.id)), regions = new Map(project.regions.map(region => [region.id, region]));
    const group = [...new Set(selection.regionIds ?? [])].filter(id => { const region = regions.get(id); return region !== undefined && tracks.has(region.trackId); });
    const primary = group.includes(selection.regionId ?? '') ? regions.get(selection.regionId!) : regions.get(group[0]);
    const { track, region, notes } = resolveEditorSelection(project, { ...selection, regionId: primary?.id, trackId: primary?.trackId ?? selection.trackId });
    return { ...(track ? { trackId: track.id } : {}), ...(region ? { regionId: region.id } : {}), regionIds: group,
      ...(group.length > 1 && selection.multiNoteIds?.length ? { multiNoteIds:selection.multiNoteIds } : {}),
      noteIds: notes.map(note => note.id), focus: selection.focus };
  }
  const { track, region, notes } = resolveEditorSelection(project, selection);
  return {
    ...(track ? { trackId: track.id } : {}),
    ...(region ? { regionId: region.id } : {}),
    noteIds: notes.map(note => note.id),
    focus: selection.focus,
  };
}

export function selectionAfterTrackDelete(before: Project, after: Project, saved: EditorSelection, removedTrackId: string, filter: string): EditorSelection {
  const rows = new Map(before.tracks.map((item, index) => [item.id, index])), origin = rows.get(removedTrackId) ?? 0;
  const visible = new Set(filterTracks(after.tracks, filter).map(item => item.id));
  const nearest = (ids: ReadonlySet<string>) => {
    let best: Track | undefined, distance = Infinity, nextSide = false;
    for (const item of after.tracks) if (ids.has(item.id)) {
      const row = rows.get(item.id) ?? origin, delta = Math.abs(row - origin), next = row >= origin;
      if (delta < distance || delta === distance && next && !nextSide) { best = item; distance = delta; nextSide = next; }
    }
    return best;
  };
  const regions = new Map(after.regions.map(item => [item.id, item])), ids = (saved.regionIds ?? (saved.regionId ? [saved.regionId] : [])).filter(id => regions.has(id));
  let primary = ids.includes(saved.regionId ?? '') ? regions.get(saved.regionId!) : undefined;
  if (ids.length) {
    if (!primary) {
      const groupTracks = new Set(ids.map(id => regions.get(id)!.trackId)), visibleGroup = new Set([...groupTracks].filter(id => visible.has(id)));
      const chosen = nearest(visibleGroup.size ? visibleGroup : groupTracks);
      primary = ids.map(id => regions.get(id)!).find(item => item.trackId === chosen?.id);
    }
    return normalizeEditorSelection(after, { trackId: primary?.trackId, regionId: primary?.id, regionIds: ids, noteIds: primary?.id === saved.regionId ? saved.noteIds : [], focus: saved.focus });
  }
  const chosen = nearest(visible.size ? visible : new Set(after.tracks.map(item => item.id))), first = after.regions.find(item => item.trackId === chosen?.id);
  return normalizeEditorSelection(after, { trackId: chosen?.id, regionId: first?.id, regionIds: first ? [first.id] : [], noteIds: [], focus: saved.focus });
}
