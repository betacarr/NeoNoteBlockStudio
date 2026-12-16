import type {Project} from './types';
import {arrangementGroupMembers} from './arrangement-track-groups';
import {audioTrackParents} from './audio-clips';
import {filterTracks} from './track-filter';

export function arrangementTrackVisibility(project:Project, filter='') {
  // Display sources include ordinary folder members so a collapsed folder can
  // still contribute its UI-only header, but not a selectable/writable lane.
  const display=filterTracks(project.tracks,filter).filter(track=>
    !audioTrackParents(project.tracks,track).some(parent=>parent.audioGroup?.collapsed));
  const folded=new Set(arrangementGroupMembers(project).flatMap(group=>group.collapsed?group.trackIds:[]));
  const visible=new Set<string>(),editable=new Set<string>();
  for(const track of display)if(!folded.has(track.id)){
    visible.add(track.id);if(!track.locked)editable.add(track.id);
  }
  return {display,visible,editable};
}
