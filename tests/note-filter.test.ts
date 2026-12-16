import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject,newNote,newTrack } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import { selectPitchRows, type PitchRowMode, noteScopeSource, checkedSelection, filterOwners, filterOwnersEditable, planNoteSelection, type FilterOptions, type NoteScopeSource } from '../src/core/note-filter';
import { commitNoteShape, openShapeSource, planNoteShape } from '../src/core/note-shape';
import { commandForShortcut, createShortcutConfig, inspectShortcuts, parseShortcutConfig } from '../src/core/shortcuts';

const n=(id:string,tick:number,midi:number,velocity=.75)=>({...newNote(tick,midi,120),velocity,id});
const highest:FilterOptions={scope:'roll',mode:'replace',rule:{kind:'highest',includeSingle:false}};
const all:FilterOptions={scope:'roll',mode:'replace',rule:{kind:'range',low:0,high:127,soft:0,loud:100}};
const found=(s:NoteScopeSource,options:FilterOptions)=>[...planNoteSelection(s,options).next]
  .map(id=>s.roll?.byId.get(id)?.original.id ?? id).sort();

function fixture(){
  const p=createProject();
  p.tracks=Array.from({length:9},(_,i)=>({...newTrack('Track '+i,i,'harp'),id:'t'+i}));
  p.tracks[3].locked=true;
  p.arrangementTrackGroups=[{id:'hidden',name:'Hidden',trackIds:['t2'],collapsed:true}];
  p.regions=p.tracks.map((t,i)=>({id:'r'+i,trackId:t.id,patternId:'p'+(i===6?5:i),start:0,offset:i===0?120:0,length:7680,loop:i===4}));
  p.patterns=p.regions.map((_,i)=>({id:'p'+i,name:'P'+i,length:8000,notes:[
    [n('a',120,60),n('b',120,67),n('c',120,67,.25),n('d',600,54),n('e',3960,60,.45),
      {...n('g1',120,50),instrumentId:'guitar'},{...n('g2',120,55),instrumentId:'guitar'},n('outside',0,70)],
    [n('f',0,62),n('g',0,72),n('h',3840,60),n('i',480,69)],
    [n('fold',0,60)],[n('lock',0,60)],[n('loop',0,60)],
    [n('shared',0,60)],[],[n('zero',0,60,0)],[n('trigger1',0,60),n('trigger2',0,68)],
  ][i]}));
  p.tracks[8].drumPresetId='kit';
  p.drumPresets=[{id:'kit',name:'Kit',mappings:[60,68].map(midi=>({id:'m'+midi,trigger:midi,notes:[
    {id:'hit'+midi,midi:66,instrumentId:'snare',offsetBeats:0,durationBeats:.25,velocity:1},
  ]}))}];
  function select(...keys:string[]){
    const visible=arrangementTrackVisibility(p);
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r0',visible.visible)!;
    const ids=new Set([...roll.byId].filter(([,a])=>keys.includes(a.original.id)).map(([key])=>key));
    return noteScopeSource(p,'r0',ids,visible.editable,roll);
  }
  return {p,select};
}

describe('Piano Roll keyboard selection',()=>{
  function keys(source:NoteScopeSource,from:number,to:number,mode:PitchRowMode='replace') {
    return [...selectPitchRows(source,from,to,mode)].map(id=>source.roll?.byId.get(id)?.original.id ?? id).sort();
  }
  it('selects simultaneous pitches across the editable projection only, in either drag direction',()=>{
    const {p,select}=fixture(), before=structuredClone(p), s=select('i','zero','shared','lock');
    expect(keys(s,60,60)).toEqual(['a','e','h']);
    expect(keys(s,60,67)).toEqual(['a','b','c','e','f','h']);
    expect(keys(s,67,60)).toEqual(keys(s,60,67));
    expect(keys(s,60,62,'add')).toEqual(['a','e','f','h','i']);
    expect(keys(s,70,70)).toEqual([]);
    expect(p).toEqual(before);
  });
  it('completes a partial row then toggles the complete matching rows off without losing other pitches',()=>{
    const {select}=fixture();
    expect(keys(select('b','a'),67,67,'toggle')).toEqual(['a','b','c']);
    expect(keys(select('b','c','a'),67,67,'toggle')).toEqual(['a']);
    expect(keys(select('a','h','e','f','i'),62,60,'toggle')).toEqual(['i']);
    expect(keys(select('a','h','e','f','i'),63,65,'toggle')).toEqual(['a','e','f','h','i']);
  });
  it('uses the primary trigger family; matching MIDI numbers in pitched clips or another kit are not hits',()=>{
    const {p}=fixture();p.tracks[1].drumPresetId='kit2';
    const visible=arrangementTrackVisibility(p);
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r8',visible.visible)!;
    const s=noteScopeSource(p,'r8',new Set(),visible.editable,roll);
    expect(keys(s,60,70)).toEqual(['trigger1','trigger2']);
    expect(keys(s,60,60)).toEqual(['trigger1']);
  });
  it('distinguishes explicit GM percussion from ordinary pitch rows, including implicit route 10',()=>{
    const {p,select}=fixture();
    p.tracks[1].midiChannel=9;
    p.tracks.push({...newTrack('Tenth',9,'harp'),id:'t9'});
    p.regions.push({...p.regions[1],id:'r9',trackId:'t9',patternId:'p9'});
    p.patterns.push({id:'p9',name:'Tenth',length:8000,notes:[n('implicit',0,60)]});
    expect(keys(select(),60,60)).toEqual(['a','e','implicit']);
    p.tracks[0].midiChannel=9;
    expect(keys(select(),60,60)).toEqual(['a','e','h']);
  });
  it('does not select off-clip source notes or hidden aliases in single-region mode, even when adding',()=>{
    const {p}=fixture(),source=()=>noteScopeSource(p,'r0',new Set(['outside','c']),arrangementTrackVisibility(p).editable);
    expect(keys(source(),60,60,'add')).toEqual(['a','c','e']);
    expect(keys(source(),70,70)).toEqual([]);
    p.regions.push({...p.regions[0],id:'folded-alias',trackId:'t2'});
    expect(keys(source(),0,127,'add')).toEqual([]);
  });
  it('rejects invalid bounds or mode rather than extending a row through an undefined pitch',()=>{
    const s=fixture().select();
    for (const bad of [-1,128,NaN,1.5,Infinity]) expect(()=>keys(s,60,bad)).toThrow(/琴键/);
    expect(()=>keys(s,60,60,'all' as PitchRowMode)).toThrow(/琴键/);
  });
});

describe('non-destructive roll condition selection',()=>{
  it('chooses chord extremes by clip, track, timbre and exact tick, keeping all tied pitches',()=>{
    const {p,select}=fixture(),before=structuredClone(p), s=select();
    expect(found(s,highest)).toEqual(['b','c','g','g2']);
    expect(found(s,{...highest,rule:{kind:'lowest',includeSingle:false}})).toEqual(['a','f','g1']);
    expect(found(s,{...highest,scope:'primary'})).toEqual(['b','c','g2']);
    expect(found(s,{...highest,rule:{kind:'highest',includeSingle:true}})).toEqual(['b','c','d','e','g','g2','h','i']);
    expect(planNoteSelection(s,highest).drum).toBe(2);
    expect(p).toEqual(before);
  });
  it('does not combine independent overlapping clips, or staggered arpeggios on a single track',()=>{
    const {p,select}=fixture();
    p.regions[1].trackId='t0';
    expect(found(select(),highest)).toEqual(['b','c','g','g2']);
    p.patterns[1].notes[1].tick=1;
    expect(found(select(),highest)).toEqual(['b','c','g2']);
  });
  it('selects same keys with separate trigger and melodic domains, including multiple seed pitches',()=>{
    const {select}=fixture(), pitch={...highest,rule:{kind:'pitch'} as const};
    expect(found(select('a'),pitch)).toEqual(['a','e','h']);
    expect(found(select('trigger1'),pitch)).toEqual(['trigger1']);
    expect(found(select('a','i'),pitch)).toEqual(['a','e','h','i']);
    expect(()=>planNoteSelection(select(),pitch)).toThrow(/参考/);
  });
  it('matches real bar position after offsets and partial meter changes; no automatic quantization',()=>{
    const {p,select}=fixture(), position={...highest,rule:{kind:'position'} as const};
    expect(found(select('d'),position)).toEqual(['d','i']);
    p.patterns[0].notes.push(n('sync',4440,71),n('late',4441,71));
    expect(found(select('d'),position)).toEqual(['d','i','sync']);
    p.timeSignatures=[{tick:0,numerator:4,denominator:4},{tick:2300,numerator:3,denominator:4}];
    p.patterns[0].notes.push(n('new-meter',2900,70),n('new-meter-next',5780,70));
    expect(found(select('d'),position)).toEqual(['d','i']);
    expect(found(select('new-meter'),position)).toEqual(['new-meter','new-meter-next']);
  });
  it('supports intersections, adding and subtracting without carrying protected ids forward',()=>{
    const {select}=fixture(),s=select('a','b','c','d','f','fold','lock');
    expect(found(s,{...highest,scope:'selection'})).toEqual(['b','c']);
    expect(found(s,{...highest,mode:'add'})).toEqual(['a','b','c','d','f','g','g2']);
    expect(found(s,{...highest,mode:'subtract'})).toEqual(['a','d','f']);
    expect(found(s,{...highest,rule:{kind:'range',low:60,high:67,soft:25,loud:45}})).toEqual(['c','e']);
    expect(()=>checkedSelection(s,s.input)).toThrow(/不可编辑/);
    expect(checkedSelection(s,new Set(s.selected.map(h=>h.note.id))).size).toBe(5);
  });
  it('a subsequent real batch edit cannot write to hidden / locked / looped / linked or off-clip material',()=>{
    const {p,select}=fixture(),s=select('fold','lock','loop','shared','zero'),before=structuredClone(p);
    expect(s.skipped).toMatchObject({protected:2,shared:3,silent:1});
    const selected=planNoteSelection(s,highest);
    expect(p).toEqual(before);
    const visible=arrangementTrackVisibility(p).editable;
    const source=openShapeSource(p,'r0',selected.next,visible,s.roll);
    const changed=produce(p,d=>{
      commitNoteShape(d,planNoteShape(source,{kind:'trim',gap:8,following:'roll'}));
    });
    expect(changed).toBe(p);
    const hits=planNoteSelection(s,all);
    const target=openShapeSource(p,'r0',hits.next,visible,s.roll);
    const result=produce(p,d=>{commitNoteShape(d,planNoteShape(target,{kind:'ramp',start:-.2,end:.1,curve:'linear'}));});
    expect(result.patterns.slice(2,8)).toEqual(p.patterns.slice(2,8));
    expect(result.patterns[0].notes.at(-1)).toEqual(p.patterns[0].notes.at(-1));
    expect(result.patterns[0].notes[0].velocity).toBeCloseTo(.55);
    expect(result.patterns[8].notes[0].velocity).toBeCloseTo(.55);
  });
  it('single-region ids are native, with cropped and protected aliases unavailable',()=>{
    const {p}=fixture(), single=()=>noteScopeSource(p,'r0',new Set(['a']),arrangementTrackVisibility(p).editable);
    expect(found(single(),highest)).toEqual(['b','c','g2']);
    expect(single().skipped.cropped).toBe(1);
    p.regions.push({...p.regions[0],id:'hidden-owner',trackId:'t2'});
    expect(single().hits).toHaveLength(0);
    expect(found(single(),all)).toEqual([]);
  });
  it('invalidates an active filter when an owner is later folded, locked, cropped or linked',()=>{
    const {p,select}=fixture(),source=select();
    const owners=filterOwners(source,planNoteSelection(source,highest).next);
    const valid=(v:typeof p)=>filterOwnersEditable(v,arrangementTrackVisibility(v).editable,owners);
    expect(valid(p)).toBe(true);
    expect(valid(produce(p,d=>{d.tracks[1].locked=true;}))).toBe(false);
    expect(valid(produce(p,d=>{d.arrangementTrackGroups![0].trackIds.push('t1');}))).toBe(false);
    expect(valid(produce(p,d=>{d.regions[1].length--;}))).toBe(false);
    expect(valid(produce(p,d=>{d.regions[1].loop=true;}))).toBe(false);
    expect(valid(produce(p,d=>{d.regions[2].patternId='p0';}))).toBe(false);
    expect(valid(produce(p,d=>{d.regions.splice(1,1);}))).toBe(false);
    expect(valid(produce(p,d=>{d.tracks[7].locked=true;}))).toBe(true);
  });
  it('validates impossible ranges and leaves the source selection alone',()=>{
    const {select}=fixture(),s=select('a');
    for (const [low,high,soft,loud] of [[67,60,10,20],[50,66,100,0],[0,128,0,100],[0,10,NaN,100]]) {
      expect(()=>planNoteSelection(s,{...all,rule:{kind:'range',low,high,soft,loud}})).toThrow();
    }
    expect(s.input.size).toBe(1);
    expect(s.selected[0].note.midi).toBe(60);
  });
  it('offers optional shortcuts on both platforms without occupying existing keys',()=>{
    for(const platform of ['darwin','win32']) for (const preset of ['fl','nbs','logic'] as const){
      for(const command of ['edit-time-range','drum-steps','note-shape','note-filter'] as const){
        expect(inspectShortcuts(preset,{},platform).effective[command]).toBe('');
        const config=createShortcutConfig({preset,shortcuts:{[command]:'Ctrl+Alt+1'}},platform);
        expect(parseShortcutConfig(JSON.stringify(config),platform).config).toEqual(config);
        expect(commandForShortcut('Ctrl+Alt+1',inspectShortcuts(preset,config.shortcuts,platform).effective,platform)).toBe(command);
        expect(inspectShortcuts(preset,{[command]:'Ctrl+Z'},platform).issues.length).toBeGreaterThan(0);
      }
    }
  });
});
