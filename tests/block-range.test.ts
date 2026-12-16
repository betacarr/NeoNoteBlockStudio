import { describe,expect,it } from 'vitest';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject, newNote, newTrack } from '../src/core/project';
import { focusRollSource, projectMultiRoll } from '../src/core/multi-roll';
import { noteScopeSource, planNoteSelection, type FilterOptions, type NoteScopeSource, type NoteRule } from '../src/core/note-filter';
import { openTransposeSource, planRegionTranspose } from '../src/core/region-transpose';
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
const outside={kind:'block-range',issue:'outside'} as const;
const low={...outside,issue:'low'} as const,high={...outside,issue:'high'} as const;
const format={...outside,issue:'format'} as const;
const info=(s:NoteScopeSource,opts:Partial<FilterOptions>={})=>
  planNoteSelection(s,{scope:'roll',mode:'replace',rule:outside,...opts});

describe('select outside the configured note-block pitch range',()=>{
  it('applies the effective instrument and cent offsets at both inclusive endpoints',()=>{
    const p=createProject();
    p.instruments=p.instruments.map(i=>i.id==='bell'?{...i,rootMidi:90}:i);
    p.patterns[0].notes=[
      note('bottom',0,240,54),note('top',120,240,78),note('too high',180,240,79),
      {...note('flat',240,240,54),detune:-1},{...note('sharp',360,240,78),detune:1},
      {...note('bell',480,240,90),instrumentId:'bell'},
      {...note('low bell',480,240,77),instrumentId:'bell'},
      {...note('bell at top',480,240,101),instrumentId:'bell',detune:100},
      {...note('raised',600,240,53),detune:100},{...note('lowered',600,240,80),detune:-200},
    ];
    const snap=structuredClone(p),s=source(p);
    expect(names(s,outside)).toEqual(['flat','low bell','sharp','too high']);
    expect(names(s,low)).toEqual(['flat','low bell']);expect(names(s,high)).toEqual(['sharp','too high']);
    expect(names(s,format)).toEqual([]);expect(info(s).rangeInfo).toEqual({low:2,high:2,format:0});
    expect(p).toEqual(snap);
  });

  it('separates ordinary NBS key limits from sample transposition and never folds selected notes',()=>{
    const p=createProject();
    p.instruments=p.instruments.map(i=>i.id==='harp'?{...i,rootMidi:24}:i.id==='bell'?{...i,rootMidi:110}:i);
    p.patterns[0].notes=[note('low',0,240,20),{...note('high',240,240,109),instrumentId:'bell'},
      {...note('21',480,240,21),detune:-100},{...note('108',480,240,108),detune:100,instrumentId:'bell'},
      note('within-format',720,240,37)];
    const s=source(p);
    expect(names(s,format)).toEqual(['high','low']);
    expect(names(s,outside)).toEqual(['within-format']);
    expect(info(s).rangeInfo).toEqual({low:0,high:1,format:2});
    expect(()=>names(s,{...outside,issue:'bogus'} as unknown as NoteRule)).toThrow(/检查/);
    p.patterns[0].notes[0].instrumentId='missing';expect(()=>names(s,low)).toThrow(/乐器/);
  });

  it('counts only eligible visible pitched voices inside the chosen cycle; leaves aliases and percussion alone',()=>{
    const p=createProject();p.cycle={start:240,end:720,enabled:false};
    p.regions[0].offset=120;
    p.patterns[0].notes=[note('crop',0,240,28),note('first',120,240,38),
      note('inside',360,240,39),{...note('kick',360,120,39),instrumentId:'basedrum'},
      {...note('silent',360,120,39),velocity:0}];
    add(p,'later',480,90);add(p,'locked',480,90).locked=true;
    add(p,'drums',480,12).midiChannel=9;add(p,'kit',480,117).drumPresetId='kit';
    add(p,'loop',480,19);p.regions[5].loop=true;
    add(p,'visible-link',480,89);add(p,'hidden',480,19);add(p,'hidden-link',480,19);
    p.regions[8].patternId=p.regions[6].patternId;
    p.arrangementTrackGroups=[{id:'g',name:'hidden',collapsed:true,trackIds:[p.tracks[7].id,p.tracks[8].id]}];
    const s=projected(p,['later','first']),opts={time:'inside'} as const;
    expect(names(s,outside,opts)).toEqual(['inside','later']);
    expect(names(s,outside,{...opts,scope:'primary'})).toEqual(['inside']);
    expect(names(s,outside,{...opts,scope:'selection'})).toEqual(['later']);
    expect(names(s,outside,{...opts,mode:'subtract'})).toEqual(['first']);
    expect(names(projected(p,[],true),outside)).toEqual(['first','inside']);
    expect(info(s,opts)).toMatchObject({rangeInfo:{low:1,high:1,format:0},drum:3});
  });

  it('agrees with regional range previews for 20k mixed-instrument notes, including channel 10 fallback',()=>{
    const p=createProject();p.instruments=p.instruments.map(i=>i.id==='bell'?{...i,rootMidi:90}:i);
    for(let i=1;i<20;i++)add(p,'part'+i,0);
    for(const [i,pt] of p.patterns.entries()) {
      pt.notes=Array.from({length:1000},(_,j)=>({...note('n'+i+'-'+j,j,1,20+(i*13+j*3)%90),
        detune:(j*11)%99-43,instrumentId:j%3===0?'bell':j%17===0?'snare':'harp'}));
    }
    const selected=info(projected(p)),regions=openTransposeSource(p,new Set(p.regions.map(r=>r.id)));
    const check=planRegionTranspose(regions,0);
    expect(selected.matched).toBeGreaterThan(10000);
    expect(selected.matched).toBe(check.before);
    expect(selected.drum).toBe(regions.drums);
    expect(regions.implicitChannelRows.length).toBe(1);
  });
});
