import { describe, expect, it } from 'vitest';
import { createProject, newTrack } from '../src/core/project';
import {
  applyArrangementTrackAction as apply,
  arrangementMoveSources as select,
  arrangementTrackStep as step,
  SIBLING_TRACKS_ONLY,
  visibleArrangementTracks,
} from '../src/core/arrangement-track-groups';
import { TrackHeaderWheel } from '../src/ui/track-header-wheel';
import { openNbsx, saveNbsx } from '../src/core/container';

function fixture() {
  const project = createProject('Ordering');
  project.regions = []; project.patterns = [];
  project.tracks = Array.from({length:11}, (_,i) => ({ ...newTrack('Track ' + i,i), id: 't' + i, locked:i===4 }));
  project.arrangementTrackGroups = [
    { id: 'b', name:'Drums', trackIds:['t1','t3','t5','t7'], collapsed:false },
    { id: 'c', name:'Strings', trackIds:['t6','t9'], collapsed:true },
  ];
  const view = () => visibleArrangementTracks(project,new Set(project.tracks.map(t => t.id))).map(r => r.track.id);
  return {project, view};
}

describe('Atomic sibling-track moves', () => {
  it('takes the displayed order rather than click or drag order and never unpacks other groups', () => {
    const {project:p,view} = fixture(), original = structuredClone(p);
    const sources=['t4','t0','t2'];
    expect(select(p,'t4',sources)).toEqual(['t0','t2','t4']);
    expect(apply(p,{type:'move',source:'t4',sources,target:'t9',after:true})).toBeUndefined();
    expect(view()).toEqual(['t1','t3','t5','t7','t6','t0','t2','t4','t8','t10']);
    expect(p.arrangementTrackGroups).toEqual(original.arrangementTrackGroups);
    expect(p.tracks.find(t => t.id==='t4')?.locked).toBe(true);
    const saved = openNbsx(saveNbsx(p));
    expect(saved.tracks.map(t=>t.id)).toEqual(p.tracks.map(t=>t.id));
    expect(saved.arrangementTrackGroups).toEqual(p.arrangementTrackGroups);
  });
  it('reorders child slots together, never moving a parent or an unrelated slot', () => {
    const {project:p,view} = fixture();
    const sources=['t5','t1'];
    expect(apply(p,{type:'move',source:'t5',sources,target:'t7',after:true})).toBeUndefined();
    expect(p.arrangementTrackGroups?.[0].trackIds).toEqual(['t3','t7','t1','t5']);
    expect(p.tracks.map(t=>t.id)).toEqual(['t0','t3','t2','t7','t4','t1','t6','t5','t8','t9','t10']);
    expect(view()).toEqual(['t0','t3','t7','t1','t5','t2','t4','t6','t8','t10']);
  });
  it('rejects mixed, hidden, unknown, malformed, and stem descendants without partial movement', () => {
    const {project:p}=fixture();
    Object.assign(p.tracks[8],{kind:'audio',audioGroup:{collapsed:false,sourceClipId:''}});
    Object.assign(p.tracks[10],{kind:'audio',parentTrackId:'t8'});
    const prior=structuredClone(p);
    for(const [source,other] of [['t0','t1'],['t1','t2'],['t6','t9'],['t0','missing'],['t0','t8'],['t0','t10']]){
      expect(select(p,source,[source,other])).toBeUndefined();
      expect(apply(p,{type:'move',source,sources:[source,other],target:'t4',after:true})).toBe(SIBLING_TRACKS_ONLY);
    }
    for(const sources of [[],['t2'],['t0','t2']]){
      expect(apply(p,{type:'move',source:'t0',sources,target:'t4',after:true,wholeGroup:sources.length>1})).toBeTruthy();
    }
    expect(select(p,'t0',['t1','t3'])).toEqual(['t0']);
    expect(p).toEqual(prior);
  });
  it('steps as a stable block and stops at the boundaries of that level', () => {
    const {project:p, view}=fixture();
    expect(step(p,'t2',-1,false,['t0','t2'])).toBeUndefined();
    expect(step(p,'t2',1,false,['t1','t2'])).toBeUndefined();
    expect(step(p,'t2',1,false,['t2','t4'])).toEqual({type:'move',source:'t2',sources:['t2','t4'],target:'t6',after:true,wholeGroup:false});
    apply(p,step(p,'t2',1,false,['t2','t4'])!);
    expect(view()).toEqual(['t0','t1','t3','t5','t7','t6','t2','t4','t8','t10']);
    apply(p,step(p,'t3',-1,false,['t5','t3'])!);
    expect(p.arrangementTrackGroups?.[0].trackIds).toEqual(['t3','t5','t1','t7']);
    expect(step(p,'t3',-1,false,['t5','t3'])).toBeUndefined();
    expect(step(p,'t6',1,true,['t5','t3'])).toEqual({type:'move',source:'t6',target:'t2',after:true,wholeGroup:true});
  });
  it('leaves the actual document order alone on a no-op even for non-contiguous groups', () => {
    const {project:p}=fixture(), prior=structuredClone(p);
    apply(p,{type:'move',source:'t2',sources:['t4','t2'],target:'t1',after:true});
    expect(p).toEqual(prior);
    apply(p,{type:'move',source:'t3',sources:['t3','t5'],target:'t5',after:true});
    expect(p).toEqual(prior);
  });
});
describe('Shift + wheel over a header', () => {
  it('accumulates fine trackpad deltas, accepts Chromium horizontal shift, and pins one row through a burst', () => {
    const wheel=new TrackHeaderWheel();
    const feed=(id:string,at:number,x:number,y:number,pos=40,mode=0)=>wheel.next(id,{
      clientX:40,clientY:pos,timeStamp:at,deltaX:x,deltaY:y,deltaMode:mode
    });
    expect(feed('a',11,0,18)).toBeUndefined();
    expect(feed('a',31,0,32)).toEqual({id:'a',direction:1});
    expect(feed('b',42,100,0)).toBeUndefined();
    expect(feed('b',170,100,0)).toEqual({id:'a',direction:1});
    expect(feed('b',280,0,-100)).toEqual({id:'a',direction:-1});
    expect(feed('b',400,-54,0,95)).toEqual({id:'b',direction:-1});
    expect(feed('c',850,0,-1,95,1)).toEqual({id:'c',direction:-1});
    wheel.reset();
    expect(feed('z',866,64,0,95)).toEqual({id:'z',direction:1});
  });
});
