import {describe,expect,it} from 'vitest';
import {arrangementTrackVisibility} from '../src/core/arrangement-track-visibility';
import {createProject,newNote,newTrack,validateProject} from '../src/core/project';
import {projectMultiRoll} from '../src/core/multi-roll';
import {noteScopeSource,planNoteSelection,checkedSelection,type MuteState,type FilterOptions} from '../src/core/note-filter';
import {mutedRegionIds} from '../src/core/region-mute';

function rows(){
  const p=createProject();
  p.tracks=Array.from({length:9},(_,i)=>({...newTrack('Row '+i,i,i===1?'bell':'harp'),id:'t'+i}));
  p.tracks[2].locked=true;p.tracks[5].muted=true;
  p.arrangementTrackGroups=[{id:'g',name:'Closed',trackIds:['t3','t4'],collapsed:true}];
  p.patterns=p.tracks.map((t,i)=>({id:'p'+i,name:t.name,length:3840,notes:[
    {...newNote(0,66),id:'zero'+i,velocity:0,muted:i%2===0},
    {...newNote(960,68),id:'on'+i,muted:true},
    {...newNote(1920,70),id:'clear'+i},
  ]}));
  p.regions=p.tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:i===8?'p7':'p'+i,
    start:i===1?960:0,offset:0,length:3840,loop:i===6,muted:[1,2,3,4,6,7].includes(i)}));
  p.cycle={start:960,end:1920,enabled:false};
  validateProject(p);
  const source=(notes:string[]=[],silent=true,filter='')=>{
    const v=arrangementTrackVisibility(p,filter);
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r0',v.visible)!;
    const ids=new Set([...roll.byId].filter(([,hit])=>notes.includes(hit.original.id)).map(([id])=>id));
    return noteScopeSource(p,'r0',ids,v.editable,roll,silent);
  };
  return {p,source};
}
const opts=(state:MuteState):FilterOptions=>({scope:'roll',mode:'replace',rule:{kind:'mute-state',state}});
describe('mute-state selection is read only',()=>{
  it('separates note flags, silent velocities, muted clips, and mixer suppression',()=>{
    const {p,source}=rows();const before=structuredClone(p);
    const s=source();
    const names=(state:MuteState)=>[...planNoteSelection(s,opts(state)).next].map(id=>s.roll!.byId.get(id)!.original.id).sort();
    expect(names('note')).toEqual(['on0','on1','on5','zero0']);
    expect(names('clear')).toEqual(['clear0','clear1','clear5','zero1','zero5']);
    expect(names('zero')).toEqual(['zero0','zero1','zero5']);
    expect(names('region')).toEqual(['clear1','on1','zero1']);
    expect(names('track')).toEqual(['clear5','on5','zero5']);
    expect(p).toEqual(before);
    p.tracks[1].solo=true;
    expect(planNoteSelection(source(),opts('track')).matched).toBe(6);
  });
  it('respects primary, selection, cycle, add and subtract without admitting linked or hidden rows',()=>{
    const {source}=rows(),s=source(['on1','clear0','zero0','on2','on3','on6','on7']);
    expect(s.selected).toHaveLength(3);
    const names=(o:FilterOptions)=>[...planNoteSelection(s,o).next].map(id=>s.roll!.byId.get(id)!.original.id).sort();
    expect(names({...opts('note'),scope:'selection'})).toEqual(['on1','zero0']);
    expect(names({...opts('note'),scope:'primary'})).toEqual(['on0','zero0']);
    expect(names({...opts('note'),time:'inside'})).toEqual(['on0','on5']);
    expect(names({...opts('zero'),mode:'add'})).toEqual(['clear0','on1','zero0','zero1','zero5']);
    expect(names({...opts('zero'),mode:'subtract'})).toEqual(['clear0','on1']);
    expect(planNoteSelection(source([],true,'harp'),opts('note')).matched).toBe(3);
    const prior=source(['zero0','on1'],true);
    expect(checkedSelection(prior,prior.input)).toEqual(prior.input);
    expect(()=>planNoteSelection(source([],false),opts('note'))).toThrow(/零力度/);
    expect(()=>planNoteSelection(s,opts('other' as MuteState))).toThrow(/静音状态/);
  });
  it('selects visible muted occurrences independently of note, loop, and alias states',()=>{
    const {p}=rows(),before=structuredClone(p);
    expect([...mutedRegionIds(p)]).toEqual(['r1','r6','r7']);
    expect([...mutedRegionIds(p,'harp')]).toEqual(['r6','r7']);
    expect([...mutedRegionIds(p,'bell')]).toEqual(['r1']);
    expect([...mutedRegionIds(p,'__audio__')]).toEqual([]);
    expect(p).toEqual(before);
  });
});
