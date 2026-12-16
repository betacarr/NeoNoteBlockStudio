import { describe, expect, it } from 'vitest';
import { createProject, renderNoteEvents } from '../src/core/project';
import { applyArrangementTrackAction as edit, visibleArrangementTracks as rows } from '../src/core/arrangement-track-groups';
import { openNbsx, saveNbsx } from '../src/core/container';

function fixture() {
  const p = createProject('Folder fixture'), first = p.tracks[0];
  if (!first) throw new Error('expected initial track');
  const cloned = Array.from({length: 4}, (_, i) => ({ ...first, id: 'fixture-' + i, name: 'Track ' + i }));
  p.tracks.push(...cloned);
  return { p, first, cloned };
}
describe('arrangement track groups', () => {
  it('groups non-adjacent tracks without changing playback, document track order, or IDs; persists in NBSX', () => {
    const { p, first, cloned } = fixture(), oldOrder = p.tracks.map(t => t.id), before = renderNoteEvents(p);
    expect(edit(p, {type:'create',ids:[first.id,cloned[1].id],groupId:'g',name:'Percussion'})).toBeUndefined();
    expect(p.tracks.map(t => t.id)).toEqual(oldOrder);
    expect(renderNoteEvents(p)).toEqual(before);
    const view = new Set(p.tracks.map(t => t.id));
    expect(rows(p,view).map(x=>x.track.id)).toEqual([first.id,cloned[1].id,cloned[0].id,cloned[2].id,cloned[3].id]);
    edit(p,{type:'toggle',groupId:'g'});
    expect(rows(p,view).map(x=>x.track.id)).not.toContain(cloned[1].id);
    expect(rows(p,new Set([cloned[1].id]))[0].anchor).toBe(true);
    const recovered = openNbsx(saveNbsx(p));
    expect(recovered.arrangementTrackGroups).toEqual(p.arrangementTrackGroups);
    edit(recovered,{type:'ungroup',groupId:'g'});
    expect(rows(recovered,view).map(x=>x.track.id)).toEqual(oldOrder);
    expect(recovered.regions).toEqual(p.regions);
  });
  it('drops a top-level track relative to the visual block of a non-contiguous group', () => {
    const {p,first,cloned}=fixture(), view = new Set(p.tracks.map(t => t.id));
    edit(p,{type:'create',ids:[first.id,cloned[1].id],groupId:'g',name:'Group'});
    edit(p,{type:'move',source:cloned[2].id,target:first.id,after:true});
    expect(rows(p,view).map(r => r.track.id)).toEqual([first.id,cloned[1].id,cloned[2].id,cloned[0].id,cloned[3].id]);
  });
  it('moves members and the entire group without reparenting stems, changing region IDs or accepting cross-group members', () => {
    const {p,first,cloned}=fixture();
    Object.assign(cloned[2],{kind:'audio',audioGroup:{collapsed:false,sourceClipId:'stem'}});
    Object.assign(cloned[3],{kind:'audio',parentTrackId:cloned[2].id});
    expect(edit(p,{type:'create',ids:[cloned[2].id,cloned[3].id],groupId:'blocked',name:'bad'})).toBeTruthy();
    edit(p,{type:'create',ids:[first.id,cloned[1].id],groupId:'g',name:'Group'});
    expect(edit(p,{type:'move',source:cloned[1].id,target:cloned[0].id,after:false})).toBeTruthy();
    expect(edit(p,{type:'move',source:cloned[1].id,target:first.id,after:false})).toBeUndefined();
    expect(p.arrangementTrackGroups?.[0].trackIds).toEqual([cloned[1].id,first.id]);
    expect(edit(p,{type:'move',source:cloned[1].id,target:cloned[2].id,after:true,wholeGroup:true})).toBeUndefined();
    expect(p.tracks.map(t=>t.id)).toEqual([cloned[0].id,cloned[2].id,cloned[3].id,cloned[1].id,first.id]);
    expect(p.tracks.find(t=>t.id===cloned[3].id)?.parentTrackId).toBe(cloned[2].id);
    expect(p.regions[0].trackId).toBe(first.id);
  });
});

