import { describe,expect,it } from 'vitest';
import { createProject,newNote,newTrack } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { checkedSelection, noteScopeSource } from '../src/core/note-filter';
import {
  nearestEvent, noteEventIndex, noteEventRows, selectEventRows, visibleEvents, type EventQuery, type EventSelection,
} from '../src/core/note-events';

const n=(id:string,tick:number,midi:number,velocity=.75,duration=120)=>({...newNote(tick,midi,duration),velocity,id});
function fixture() {
  const p=createProject();
  p.tracks=Array.from({length:7},(_,i)=>({...newTrack('Track '+i,i,'harp'),id:'t'+i}));
  p.tracks[3].locked=true;
  p.arrangementTrackGroups=[{id:'hidden',name:'Hidden',trackIds:['t2'],collapsed:true}];
  p.regions=p.tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+(i===6?5:i),start:i===0?480:0,offset:i===0?240:0,length:4800,loop:i===4}));
  p.patterns=p.regions.map((_,i)=>({id:'p'+i,name:'乐句 '+i,length:6000,notes:[
    [n('double',720,60),n('other',720,60,.12),n('sharp',240,61),n('cut',239,71)],
    [n('high',960,72,.99,960),n('zero',1440,58,0),{...n('silent',0,66),muted:true}],
    [n('fold',0,60)],[n('lock',0,60)],[n('loop',0,60)],[n('shared',0,60)],[],
  ][i]}));
  const visible=arrangementTrackVisibility(p);
  const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r0',visible.visible)!;
  const ids=new Set([...roll.byId].filter(([,a])=>['double','high','zero','lock','shared'].includes(a.original.id)).map(([id])=>id));
  const source=noteScopeSource(p,'r0',ids,visible.editable,roll,true), index=noteEventIndex(source);
  const opts:EventQuery={scope:'roll',sort:'time',search:''};
  const rows=(query:Partial<EventQuery>={})=>noteEventRows(index,{...opts,...query});
  const names=(query:Partial<EventQuery>={})=>rows(query).map(row=>roll.byId.get(row.note.id)!.original.id);
  return {p,source,rows,names};
}

describe('Editable note event list',()=>{
  it('positions trimmed occurrences in project time without merging identical onsets or including hidden owners',()=>{
    const {p,source,rows,names}=fixture(), snapshot=structuredClone(p);
    expect(names()).toEqual(['silent','sharp','double','other','high','zero']);
    expect(rows().map(x=>x.tick)).toEqual([0,480,960,960,960,1440]);
    expect(names({scope:'selection'})).toEqual(['double','high','zero']);
    expect(names({scope:'primary'})).toEqual(['sharp','double','other']);
    expect(source.skipped).toEqual({protected:2,shared:3,cropped:0,silent:0});
    expect(names({sort:'velocity'})).toEqual(['high','silent','sharp','double','other','zero']);
    expect(names({sort:'duration'})[0]).toBe('high');
    expect(names({sort:'pitch'})[0]).toBe('zero');
    expect(p).toEqual(snapshot);
  });
  it('allows exact key, MIDI, project tick and combined owner label search',()=>{
    const {names}=fixture();
    for (const search of ['c4','60','MIDI 60']) expect(names({search})).toEqual(['double','other']);
    for (const search of ['C#4','c♯4']) expect(names({search})).toEqual(['sharp']);
    expect(names({search:'@960'})).toEqual(['double','other','high']);
    expect(names({search:'track 1 乐句'})).toEqual(['silent','high','zero']);
    expect(names({search:'@720'})).toEqual([]);
    expect(names({search:'MIDI 128'})).toEqual([]);
  });
  it('tracks an additive range by occurrence, respects a reverse gesture and never picks an unseen row',()=>{
    const {rows,source}=fixture(), list=rows();
    let sel:EventSelection={active:0,anchor:0,ids:new Set()};
    sel=selectEventRows(list,sel,3);
    sel=selectEventRows(list,sel,1,true);
    sel=selectEventRows(list,sel,5,false,true);
    sel=selectEventRows(list,sel,2,false,true);
    expect([...checkedSelection(source,sel.ids)]).toEqual([1,3,5].map(i=>list[i].note.id));
    expect(selectEventRows(list,sel,100)).toBe(sel);
    expect(()=>checkedSelection(source,new Set(['lock']))).toThrow();
    expect(nearestEvent(list,720)).toBe(1);
    expect(nearestEvent(rows({sort:'duration'}),959)).toBe(0);
    expect(nearestEvent([],0)).toBe(-1);
  });
  it('bounds the live window on a 20k timeline, including both endpoints',()=>{
    const p=createProject(),r=p.regions[0],t=p.tracks[0],pattern=p.patterns[0];
    pattern.length=r.length=20000*120;
    pattern.notes=Array.from({length:20000},(_,i)=>n('n'+i,(19999-i)*120,60+i%12));
    const source=noteScopeSource(p,r.id,new Set(),new Set([t.id]),undefined,true);
    const sorted=noteEventRows(noteEventIndex(source),{scope:'roll',sort:'time',search:''});
    expect(sorted.length).toBe(20000);
    expect(sorted[0].note.id).toBe('n19999');
    expect(sorted.at(-1)!.note.id).toBe('n0');
    expect(visibleEvents(20000,0,270)).toEqual({first:0,end:13});
    expect(visibleEvents(20000,599730,270)).toEqual({first:19987,end:20000});
    const {first,end}=visibleEvents(20000,348231,270);
    expect(end-first).toBeLessThanOrEqual(18);
    expect(pattern.notes[0].id).toBe('n0');
  });
});
