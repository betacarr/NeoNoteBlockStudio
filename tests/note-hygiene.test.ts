import { describe,expect,it } from 'vitest';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject, newNote, newTrack } from '../src/core/project';
import { focusRollSource, projectMultiRoll } from '../src/core/multi-roll';
import { noteScopeSource, planNoteSelection, type FilterOptions, type NoteScopeSource, type NoteRule } from '../src/core/note-filter';
import { MAX_PROJECT_TICK } from '../src/core/expansion';
import type { Project } from '../src/core/types';

const note=(id:string,at:number,duration:number,midi=62)=>({...newNote(at,midi,duration),id});
const source=(p:Project,keys:string[]=[])=>noteScopeSource(p,p.regions[0].id,new Set(keys),arrangementTrackVisibility(p).editable);
function add(p:Project,id:string,start:number,key=62) {
  const track=newTrack(id,p.tracks.length);
  p.tracks.push(track);
  p.patterns.push({id:id+'p',name:id,length:1920,notes:[note(id,0,480,key)]});
  p.regions.push({id:id+'r',patternId:id+'p',trackId:track.id,offset:0,start,length:1920,loop:false});
  return track;
}
function projected(p:Project,keys:string[]=[],isolated=false) {
  const {editable,visible}=arrangementTrackVisibility(p);
  const raw=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),p.regions[0].id,visible)!;
  const roll=isolated?focusRollSource(raw):raw;
  const ids=new Set([...roll.byId].filter(([,v])=>keys.includes(v.original.id)).map(([id])=>id));
  return noteScopeSource(p,p.regions[0].id,ids,editable,roll);
}

const names=(s:NoteScopeSource,rule:NoteRule,opts:Partial<FilterOptions>={})=>
  [...planNoteSelection(s,{scope:'roll',mode:'replace',rule,...opts}).next]
    .map(id=>s.roll?.byId.get(id)?.original.id ?? id).sort();
const doubles={kind:'duplicates'} as const, tails={kind:'long-tail'} as const;

describe('non-destructive note diagnostics',()=>{
  it('keeps the first pattern entry, and never treats any timbral, spatial or MIDI property mismatch as an extra',()=>{
    const p=createProject(), base={...note('z',480,960), instrumentId:'pling',sourceProgram:43,
      midiSource:{onOrder:3,offOrder:9,releaseVelocity:64,offSourceTrack:2}};
    p.patterns[0].notes=[base,{...base,id:'a'},structuredClone({...base,id:'b'}),
      {...base,id:'i',instrumentId:undefined},{...base,id:'p',pan:0.2},{...base,id:'h',height:20},
      {...base,id:'d',detune:1},{...base,id:'g',sourceProgram:44},{...base,id:'v',velocity:.37},
      {...base,id:'s',midiSource:undefined},{...base,id:'t',tick:481},{...base,id:'l',duration:961},
      {...base,id:'m',midi:63},
      ...Object.keys(base.midiSource).map(k=>({...base,id:'src'+k,midiSource:{...base.midiSource,[k]:16}}))];
    const snapshot=structuredClone(p);
    expect(names(source(p),doubles)).toEqual(['a','b']);
    expect(p).toEqual(snapshot);
  });

  it('compares only the requested scope; add, subtract and replace never promote an unselected original',()=>{
    const p=createProject();
    p.patterns[0].notes=['c','b','a'].map(id=>note(id,0,240)).concat(note('other',480,0));
    const s=source(p,['a','b','other']);
    expect(names(s,doubles,{scope:'selection'})).toEqual(['a']);
    expect(names(s,doubles,{mode:'subtract',scope:'selection'})).toEqual(['b','other']);
    expect(names(s,doubles,{mode:'add'})).toEqual(['a','b','other']);
    expect(names(source(p,['b']),doubles,{scope:'selection'})).toEqual([]);
    expect(names(s,doubles)).toEqual(['a','b']);
  });

  it('keeps deliberate unisons across layers and regions; filters shared, muted-velocity, loop, locked and hidden occurrences',()=>{
    const p=createProject();
    p.patterns[0].notes=[note('orig',0,480),note('extra',0,480),{...note('silent',0,480),velocity:0}];
    for (let i=1;i<9;i++) {
      add(p,'other'+i,0);
      if(i>1) p.patterns[i].notes.push(note('extra'+i,0,480));
    }
    p.regions[2].trackId=p.tracks[0].id;p.tracks[3].locked=true;
    p.regions[4].loop=true;p.regions[5].patternId=p.regions[6].patternId;
    p.arrangementTrackGroups=[{id:'hidden',name:'Group',collapsed:true,trackIds:p.tracks.slice(7).map(t=>t.id)}];
    const s=projected(p),snapshot=structuredClone(p);
    expect(names(s,doubles)).toEqual(['extra','extra2']);
    expect(names(s,doubles,{scope:'primary'})).toEqual(['extra']);
    expect(names(projected(p,[],true),doubles)).toEqual(['extra']);
    expect(names(s,tails)).toEqual([]);
    expect(p).toEqual(snapshot);
  });

  it('does not compare starts outside clip bounds; compares tails across eligible clips at absolute ticks only',()=>{
    const p=createProject();p.cycle={start:480,end:960,enabled:false};
    Object.assign(p.regions[0],{start:480,offset:120,length:480});
    p.patterns[0].notes=[note('crop',0,2000),note('crop2',0,2000),note('long',120,481),
      note('same-start-short',120,12),note('seam',120,480),note('outside',600,1),note('outside2',600,1)];
    add(p,'other',960);
    p.regions[1].trackId=p.tracks[0].id;
    const s=projected(p,['long','seam']);
    expect(names(s,doubles)).toEqual([]);
    expect(names(s,tails)).toEqual(['long']);
    expect(names(s,tails,{time:'right'})).toEqual(['long']);
    expect(names(s,tails,{time:'outside'})).toEqual([]);
    expect(names(s,tails,{scope:'primary'})).toEqual([]);
    expect(names(s,tails,{scope:'selection'})).toEqual([]);
    expect(names(projected(p,['long','other']),tails,{scope:'selection'})).toEqual(['long']);
  });

  it('separates lanes by owning track, actual instrument and detune and avoids mapped kits',()=>{
    const p=createProject();p.tracks[0].instrumentId='harp';p.tracks[0].midiChannel=2;
    p.patterns[0].notes=[note('dry',0,960),{...note('other instrument',120,740),instrumentId:'pling'},
      {...note('tuned',240,740),detune:1},{...note('attack',480,0),instrumentId:'harp'}];
    add(p,'layer',500).midiChannel=2;
    const kit=add(p,'kit',120);kit.drumPresetId='fixture';p.patterns[2].notes.push(note('again',10,60));
    const s=projected(p);expect(names(s,tails)).toEqual(['dry']);
    expect(planNoteSelection(s,{scope:'roll',mode:'replace',rule:tails}).drum).toBe(2);
  });

  it('matches inclusive source durations, distinguishing zero from one tick and rejecting invalid bounds',()=>{
    const p=createProject();
    p.patterns[0].notes=[note('zero',0,0),note('one',120,1),note('short',240,60),note('long',360,61)];
    const s=source(p), query=(min:number,max:number)=>names(s,{kind:'duration',min,max});
    expect(query(0,0)).toEqual(['zero']);expect(query(1,60)).toEqual(['one','short']);
    expect(query(61,MAX_PROJECT_TICK)).toEqual(['long']);
    for(const [a,b] of [[1,0],[-1,10],[.5,3],[0,NaN],[0,Infinity],[0,MAX_PROJECT_TICK+1]])
      expect(()=>query(a,b)).toThrow(/非负整数/);
  });

  it('matches a quadratic independent overlap oracle on shuffled chords and equal-time attacks',()=>{
    const p=createProject();p.tracks[0].instrumentId='harp';
    let seed=9831;const rand=(size:number)=>{seed=(seed*16807)%2147483647;return seed%size;};
    const notes=p.patterns[0].notes=Array.from({length:400},(_,i)=>({...note('n'+i,rand(24)*60,rand(500),60+rand(4)),
      instrumentId:[undefined,'harp','pling'][rand(3)],detune:rand(2)}));
    const oracle=notes.filter(n=>notes.some(other=>n.tick<other.tick && n.tick+n.duration>other.tick &&
      (n.instrumentId ?? 'harp')===(other.instrumentId ?? 'harp') && n.detune===other.detune &&
      n.midi===other.midi)).map(n=>n.id).sort();
    expect(names(source(p),tails)).toEqual(oracle);
  });

  it('indexes a 20k-note fixture without losing simultaneous extras or release crossings',()=>{
    const p=createProject();p.regions[0].length=p.patterns[0].length=10000;
    p.patterns[0].notes=Array.from({length:20000},(_,i)=>note('n'+i,i>>1,2));
    const s=source(p);
    expect(names(s,doubles)).toHaveLength(10000);
    expect(names(s,tails)).toHaveLength(19998);
  });
});
