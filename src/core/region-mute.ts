import { arrangementTrackVisibility } from './arrangement-track-visibility';
import type { Project } from './types';

/** Only explicit occurrence mute flags, never muted/unsoloed parent tracks.
 * Keep the selection read-only and aligned with the current visible filter. */
export function mutedRegionIds(project:Project, filter='') {
  const editable=arrangementTrackVisibility(project,filter).editable;
  for (const t of project.tracks) if (t.kind==='audio') editable.delete(t.id);
  return new Set(project.regions.filter(r=>r.muted && editable.has(r.trackId)).map(r=>r.id));
}

/** Audition an arrangement without altering any notes, pattern links, or
 * mixer channels. Validate the entire selection before changing an occurrence. */
export function setRegionMute(project:Project, ids:ReadonlySet<string>, muted:boolean, filter='') {
  if (!ids.size) throw new Error('请先选择 MIDI 片段。');
  const editable=arrangementTrackVisibility(project,filter).editable;
  const tracks=new Map(project.tracks.map(t=>[t.id,t]));
  const selected=project.regions.filter(r=>ids.has(r.id));
  if (selected.length!==ids.size) throw new Error('所选片段已变化，请重新选择。');
  for (const r of selected) {
    const track=tracks.get(r.trackId);
    if (!track || !editable.has(r.trackId) || track.kind==='audio')
      throw new Error('选区含锁定、隐藏、折叠或音频轨道，未更改静音状态。');
  }
  for (const r of selected) {
    if (muted) r.muted=true;
    else delete r.muted;
  }
}
