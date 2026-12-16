import { describe,expect,it } from 'vitest';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject, newNote, newTrack } from '../src/core/project';
import { focusRollSource, projectMultiRoll } from '../src/core/multi-roll';
import { noteScopeSource, planCycleSelection, planNoteSelection, type FilterOptions, type NoteScopeSource, type NoteTime } from '../src/core/note-filter';
import { commandForShortcut, inspectShortcuts } from '../src/core/shortcuts';
import type { Project } from '../src/core/types';

const note=(id:string,at:number,duration:number,midi=62)=>({...newNote(at,midi,duration),id});
function fixture() {
  const p=createProject();
  p.tempos.push({tick:900,bpm:135});
  p.timeSignatures.push({tick:900,numerator:5,denominator:8});
  p.cycle={start:480,end:1440,enabled:false};
  p.regions[0].offset=120;
  p.patterns[0].notes=[
    note('cropped',0,1000), note('pre',120,480), note('left',240,481),
    note('both',360,1210), note('inside',600,960,61), note('trigger',720,0),
    note('right',1320,280), note('next',1560,480), {...note('silent',600,120),velocity:0},
  ];
  return p;
}
const source=(p:Project,keys:string[]=[])=>noteScopeSource(p,p.regions[0].id,new Set(keys),arrangementTrackVisibility(p).editable);
const choose=(s:NoteScopeSource,time:NoteTime,options:Partial<FilterOptions>={})=>
  planNoteSelection(s,{scope:'roll',mode:'replace',rule:{kind:'any'},time,...options});
const names=(s:NoteScopeSource,time:NoteTime,options:Partial<FilterOptions>={})=>
  [...choose(s,time,options).next].map(id=>s.roll?.byId.get(id)?.original.id ?? id).sort();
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

describe('cycle-aware note selection',()=>{
  it('uses half-open project ticks including zero durations through offset, changing meter and tempo',()=>{
    const p=fixture(),before=structuredClone(p),s=source(p);
    expect(names(s,'inside')).toEqual(['inside','right','trigger']);
    expect(names(s,'outside')).toEqual(['both','left','next','pre']);
    expect(names(s,'overlap')).toEqual(['both','inside','left','right','trigger']);
    expect(names(s,'contained')).toEqual(['inside','trigger']);
    expect(names(s,'left')).toEqual(['both','left']);
    expect(names(s,'right')).toEqual(['both','right']);
    expect(names(s,'all')).toEqual(['both','inside','left','next','pre','right','trigger']);
    expect(s.skipped).toMatchObject({silent:1,cropped:1});
    expect(planCycleSelection(s)).toMatchObject({first:480,last:1200,matched:3,changed:true});
    expect(p).toEqual(before);
  });
  it('does not depend on playback: disabled locators work, missing or malformed choices are explicit',()=>{
    const p=fixture(),off=names(source(p),'inside');
    p.cycle!.enabled=true; expect(names(source(p),'inside')).toEqual(off);
    delete p.cycle;
    expect(()=>planCycleSelection(source(p))).toThrow(/循环范围/);
    expect(()=>names(source(p),'toString' as never)).toThrow(/时间范围/);
    expect(names(source(p),'all').length).toBe(7);
  });
  it('can intersect by pitch, duration boundaries or previous selection, or subtract without side effects',()=>{
    const p=fixture(),s=source(p,['left','right']);
    expect(names(s,'inside',{rule:{kind:'pitch'}})).toEqual(['right','trigger']);
    expect(names(s,'inside',{scope:'selection'})).toEqual(['right']);
    expect(names(s,'outside',{mode:'subtract'})).toEqual(['right']);
    expect(names(s,'inside',{mode:'add'})).toEqual(['inside','left','right','trigger']);
    expect(names(s,'inside',{rule:{kind:'range',low:61,high:61,soft:80,loud:80}})).toEqual(['inside']);
    expect([...s.input]).toEqual(['left','right']);
    expect(planCycleSelection(source(p,['inside','trigger','right'])).changed).toBe(false);
  });
  it('matches the whole chord before filtering tails; the lower sustaining note is not promoted',()=>{
    const p=fixture();
    p.patterns[0].notes=[note('sustain',240,1200,60),note('short',240,120,67)];
    const s=source(p);
    expect(names(s,'left',{rule:{kind:'highest',includeSingle:true}})).toEqual([]);
    expect(names(s,'left',{rule:{kind:'lowest',includeSingle:false}})).toEqual(['sustain']);
  });
  it('never selects an alias, cropped, locked, folded or looped occurrence; respects a focused roll',()=>{
    const p=fixture();
    add(p,'keep',480);add(p,'lock',480).locked=true;add(p,'link',480);
    p.regions.push({...p.regions.at(-1)!,id:'alias',start:960});
    add(p,'loop',480);p.regions.at(-1)!.loop=true;
    const folded=add(p,'hidden',480);p.arrangementTrackGroups=[{id:'g',name:'G',trackIds:[folded.id],collapsed:true}];
    const s=projected(p);
    expect(s.skipped).toMatchObject({protected:2,shared:3,silent:1,cropped:0});
    expect(names(s,'inside')).toEqual(['inside','keep','right','trigger']);
    expect(names(s,'inside',{scope:'primary'})).toEqual(['inside','right','trigger']);
    expect(names(projected(p,[],true),'inside')).toEqual(['inside','right','trigger']);
    expect(planCycleSelection(s).clips).toBe(2);
  });
  it('preserves trigger families, including GM channel 10 and different kits on the same MIDI key',()=>{
    const p=fixture();
    add(p,'gm1',480).midiChannel=9;add(p,'gm2',720).midiChannel=9;
    add(p,'A',480).drumPresetId='kitA';add(p,'B',480).drumPresetId='kitB';
    add(p,'A2',960).drumPresetId='kitA';
    const rule={kind:'pitch'} as const;
    expect(names(projected(p,['left']),'inside',{rule})).toEqual(['right','trigger']);
    expect(names(projected(p,['gm1']),'inside',{rule})).toEqual(['gm1','gm2']);
    expect(names(projected(p,['A']),'inside',{rule})).toEqual(['A','A2']);
    const s=projected(p), peak=choose(s,'inside',{rule:{kind:'highest',includeSingle:true}});
    expect(peak.drum).toBe(5);
    expect(peak.matched).toBe(3);
  });
  it('does not change shortcut mappings in FL/NBS or consume assigned Logic shortcuts',()=>{
    for (const os of ['Win32','MacIntel']) {
      for (const preset of ['logic','fl','nbs'] as const) {
        const value=inspectShortcuts(preset,{},os);
        expect(value.valid).toBe(true);
        expect(commandForShortcut('Shift+L',value.effective,os)).toBe(preset==='logic'?'select-cycle-notes':undefined);
      }
      const user=inspectShortcuts('logic',{'note-shape':'Shift+L'},os);
      expect(user.valid).toBe(true);
      expect(commandForShortcut('Shift+L',user.effective,os)).toBe('note-shape');
      expect(commandForShortcut('Ctrl+U',user.effective,os)).toBe('cycle-selection');
    }
  });
});
