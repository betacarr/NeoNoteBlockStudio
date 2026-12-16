import type { Project, Track } from './types';

export const canArrangeGroup = (track: Track) => !track.parentTrackId && !track.audioGroup;
export function arrangementGroupMembers(project: Project) {
  const tracks = new Map(project.tracks.map(track => [track.id, track]));
  const claimed = new Set<string>();
  return (project.arrangementTrackGroups ?? []).flatMap(group => {
    const trackIds = group.trackIds.filter(id => {
      const track = tracks.get(id);
      if (!track || !canArrangeGroup(track) || claimed.has(id)) return false;
      claimed.add(id); return true;
    });
    return trackIds.length ? [{ ...group, trackIds }] : [];
  });
}
export function visibleArrangementTracks(project: Project, visibleIds: ReadonlySet<string>) {
  const groups = arrangementGroupMembers(project), members = new Map(groups.flatMap(group => group.trackIds.map(id => [id, group] as const)));
  const seen = new Set<string>(), tracks = new Map(project.tracks.map(track => [track.id, track]));
  return project.tracks.flatMap<{ track: Track; group?: NonNullable<Project["arrangementTrackGroups"]>[number]; anchor: boolean }>((track) => {
    const group = members.get(track.id);
    if (!group) return visibleIds.has(track.id) ? [{ track, group: undefined, anchor: false }] : [];
    if (seen.has(group.id)) return [];
    seen.add(group.id);
    const ordered = group.trackIds.filter(id => visibleIds.has(id));
    return (group.collapsed ? ordered.slice(0, 1) : ordered).map((id, i) => ({ track: tracks.get(id)!, group, anchor: i === 0 }));
  });
}
export type ArrangementTrackAction =
  | { type: 'create'; ids: string[]; groupId: string; name: string }
  | { type: 'toggle' | 'ungroup'; groupId: string }
  | { type: 'rename'; groupId: string; name: string }
  | { type: 'move'; source: string; sources?: readonly string[]; target: string; after: boolean; wholeGroup?: boolean };

export const SIBLING_TRACKS_ONLY = '只能同时移动同一分组内的成员，或同级的未分组轨道。';

/** The selection belongs to the drag only if its handle is a member. Never
 * silently reduce an incompatible multi-selection to a single track. */
export function arrangementMoveSources(project: Project, source: string, marked: readonly string[]): string[] | undefined {
  const ids = new Set(marked.includes(source) ? marked : [source]);
  const groups = arrangementGroupMembers(project);
  const group = groups.find(g => g.trackIds.includes(source));
  if (group?.collapsed) return;
  const members = new Set(groups.flatMap(g => g.trackIds));
  const order = group?.trackIds ?? project.tracks.filter(t => canArrangeGroup(t) && !members.has(t.id)).map(t => t.id);
  const moving = order.filter(id => ids.has(id));
  return moving.length === ids.size ? moving : undefined;
}
export function arrangementTrackStep(project: Project, id: string, direction: -1 | 1, wholeGroup = false, marked: readonly string[] = []): ArrangementTrackAction | undefined {
  const rows = visibleArrangementTracks(project, new Set(project.tracks.map(track => track.id)));
  const current = rows.find(row => row.track.id === id);
  if (!current || !canArrangeGroup(current.track)) return;
  const siblings = rows.filter(row => !row.track.parentTrackId && (current.group && !wholeGroup ? row.group?.id === current.group.id : (!row.group || row.anchor)));
  const moving = wholeGroup ? [id] : arrangementMoveSources(project, id, marked);
  if (!moving?.length) return;
  const edge = direction < 0 ? moving[0] : moving.at(-1);
  const i = siblings.findIndex(row => row.track.id === edge), target = siblings[i + direction];
  if (i >= 0 && target) return { type: 'move', source: id, target: target.track.id, after: direction > 0, wholeGroup,
    ...(moving.length > 1 ? { sources: moving } : {}) };
}
export function applyArrangementTrackAction(project: Project, action: ArrangementTrackAction): string | undefined {
  const groups = arrangementGroupMembers(project);
  const groupByMember = new Map(groups.flatMap(group => group.trackIds.map(id => [id, group] as const)));
  if (action.type === 'create') {
    const ids = new Set(action.ids), eligible = project.tracks.filter(track => ids.has(track.id) && canArrangeGroup(track) && !groupByMember.has(track.id));
    if (eligible.length < 2 || eligible.length !== ids.size || groups.some(group => group.id === action.groupId)) return 'Select two or more ungrouped tracks.';
    project.arrangementTrackGroups = [...groups, { id: action.groupId, name: action.name.trim().slice(0, 100) || 'Group', collapsed: false, trackIds: eligible.map(t => t.id) }];
    return;
  }
  if (action.type !== 'move') {
    const group = groups.find(g => g.id === action.groupId);
    if (!group) return 'Group no longer exists.';
    if (action.type === 'ungroup') {
      project.arrangementTrackGroups = groups.filter(g => g.id !== group.id);
      return;
    }
    if (action.type === 'toggle') group.collapsed = !group.collapsed;
    if (action.type === 'rename') group.name = action.name.trim().slice(0, 100) || group.name;
    project.arrangementTrackGroups = groups; return;
  }
  const sourceGroup = groupByMember.get(action.source), targetGroup = groupByMember.get(action.target);
  if (action.sources && (!action.sources.includes(action.source) || action.wholeGroup)) return SIBLING_TRACKS_ONLY;
  const sources = action.sources ? arrangementMoveSources(project, action.source, action.sources) : [action.source];
  if (!sources) return SIBLING_TRACKS_ONLY;
  if (sources.includes(action.target) || sourceGroup && sourceGroup === targetGroup && action.wholeGroup) return;
  const source = project.tracks.find(t => t.id === action.source), target = project.tracks.find(t => t.id === action.target);
  if (!source || !target || source.parentTrackId || target.parentTrackId || source.audioGroup) return 'This track cannot be moved here.';
  const reorder = (ids: string[], from: readonly string[], at: readonly string[]) => {
    const moving = new Set(from), rest = ids.filter(id => !moving.has(id));
    const indexes = at.map(id => rest.indexOf(id)).filter(i => i >= 0);
    const index = action.after ? Math.max(...indexes) + 1 : Math.min(...indexes);
    if (!indexes.length) return ids;
    return [...rest.slice(0, index), ...from, ...rest.slice(index)];
  };
  if (sourceGroup && !action.wholeGroup) {
    if (sourceGroup !== targetGroup) return 'Drag a group header to move the entire group.';
    const reordered = reorder(sourceGroup.trackIds, sources, [target.id]);
    if (reordered.every((id, i) => id === sourceGroup.trackIds[i])) return;
    sourceGroup.trackIds = reordered;
    // Reorder member slots only; never change or reparent other tracks.
    let next = 0;
    const memberSet = new Set(sourceGroup.trackIds), tracks = new Map(project.tracks.map(t => [t.id, t]));
    project.tracks = project.tracks.map(t => memberSet.has(t.id) ? tracks.get(sourceGroup.trackIds[next++])! : t);
    project.arrangementTrackGroups = groups; return;
  }
  // Reorder the same top-level blocks the arrangement shows. Merely inserting
  // after the maximum index of a non-contiguous group can otherwise do nothing.
  const tracks = new Map(project.tracks.map(t => [t.id, t]));
  const blocks = new Map<string, string[]>();
  function topKey(track: Track) {
    let root = track;
    const seen = new Set<string>();
    while (root.parentTrackId && !seen.has(root.id)) {
      seen.add(root.id);
      const parent = tracks.get(root.parentTrackId);
      if (!parent) break;
      root = parent;
    }
    const group = groupByMember.get(root.id);
    return group ? 'group:' + group.id : 'track:' + root.id;
  }
  for (const track of project.tracks) {
    const k = topKey(track), group = groupByMember.get(track.id);
    if (group) { if (!blocks.has(k)) blocks.set(k, group.trackIds); }
    else { const block = blocks.get(k); if (block) block.push(track.id); else blocks.set(k, [track.id]); }
  }
  const moving = sources.map(id => topKey(tracks.get(id)!)), b = topKey(target);
  if (moving.includes(b)) return;
  const before = [...blocks.keys()], reordered = reorder(before, moving, [b]);
  if (reordered.every((id, i) => id === before[i])) return;
  project.tracks = reordered.flatMap(k => blocks.get(k)!.map(id => tracks.get(id)!));
  return;
}

