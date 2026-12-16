import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject, newNote, newTrack, renderNoteEvents, validateProject } from '../src/core/project';
import { createDefaultDelay } from '../src/core/delay';
import { exportMidi, importMidi } from '../src/core/midi';
import { exportNbs } from '../src/core/nbs';
import { openNbsx, saveNbsx } from '../src/core/container';
import { splitRegionGroup } from '../src/core/region-split';
import { commitRegionJoin, planRegionJoin } from '../src/core/region-join';
import type { Project } from '../src/core/types';
import { expressionFixture } from './fixtures/midi';

function lesson() {
  const p=createProject();
  p.tempos.push({tick:1440,bpm:150});
  p.timeSignatures.push({tick:1800,numerator:5,denominator:8});
  p.cycle={start:120,end:3000,enabled:true};
  p.tracks=Array.from({length:6},(_,i)=>({...newTrack('Row '+i,i),id:'t'+i,locked:i===2}));
  p.arrangementTrackGroups=[{id:'hidden',name:'Held',trackIds:['t3','t5'],collapsed:true}];
  // Contiguous folder members in track order.
  [p.tracks[4],p.tracks[5]]=[p.tracks[5],p.tracks[4]];
  p.patterns=[
    {id:'source',name:'Cropped',length:960,notes:[
      {...newNote(0,60,160),pan:.3,detune:12}, newNote(360,62,200), newNote(840,64,360),
    ]},
    {id:'after',name:'After',length:960,notes:[{...newNote(120,70,900),instrumentId:'pling'}]},
    {id:'top',name:'Top',length:1440,notes:[{...newNote(840,65,180),velocity:.7}]},
    {id:'second',name:'Double',length:1440,notes:[{...newNote(360,65,360),velocity:.6}]},
    {id:'own',name:'Other',length:1440,notes:[newNote(120,67,240)]},
  ];
  p.regions=[
    {id:'r0',trackId:'t0',patternId:'source',start:0,offset:360,length:1680,loop:true,name:'Intro',color:'#CC3344',
      chords:[{name:'C',start:0,end:1080},{name:'D',start:1080,end:2160}]},
    {id:'r1',trackId:'t0',patternId:'after',start:2160,offset:0,length:960,loop:false,chords:[{name:'G',start:0,end:960}]},
    {id:'r2',trackId:'t1',patternId:'top',start:0,offset:0,length:1440,loop:false,chords:[{name:'A',start:0,end:800}]},
    {id:'r3',trackId:'t1',patternId:'second',start:480,offset:0,length:1440,loop:false,
      chords:[{name:'A',start:0,end:960},{name:'G',start:960,end:1440}]},
    {id:'r4',trackId:'t2',patternId:'source',start:0,offset:0,length:960,loop:false},
    {id:'r5',trackId:'t3',patternId:'source',start:120,offset:0,length:960,loop:false},
    {id:'r6',trackId:'t4',patternId:'own',start:120,offset:0,length:1440,loop:false},
  ];
  return validateProject(p);
}
const selected=['r3','r1','r6','r0','r2'];
function join(p:Project,ids=selected,accepted=true) {
  const plan=planRegionJoin(p,new Set(ids));
  return produce(p,d=>{commitRegionJoin(d,plan,accepted);});
}
function timeline(p:Project) {
  return renderNoteEvents(p,true).notes.map(n=>[n.trackId,n.absoluteTick,n.duration,n.midi,n.velocity,n.effectivePan,
    n.detune,n.height,n.effectiveInstrument,n.gain]);
}
function sourceOf(p:Project,id:string) {
  return p.patterns.find(pt=>pt.id===p.regions.find(r=>r.id===id)!.patternId)!;
}

describe('join selected MIDI regions within each track',()=>{
  it('preserves gaps, per-lane timing, folded/locked aliases, overlapping unisons and full tails',()=>{
    const p=lesson(), before=structuredClone(p), plan=planRegionJoin(p,new Set(selected));
    expect(plan).toMatchObject({used:4,remaining:1,gap:480,loops:1,shared:1,overlaps:1,starts:9,tails:3,
      outside:1,outsideChords:2,needsConfirmation:true});
    expect(()=>join(p,selected,false)).toThrow(/确认/);
    const out=join(p);
    expect(p).toEqual(before);
    expect(out.patterns.map(pt=>pt.name)).toEqual(['Cropped','Other','Cropped','Top']);
    expect(out.regions.map(r=>r.id)).toEqual(['r0','r2','r4','r5','r6']);
    expect(out.regions.slice(2)).toEqual(p.regions.slice(4));
    expect(out.patterns[0]).toBe(p.patterns[0]);
    expect(out.regions[0]).toMatchObject({start:0,offset:360,length:3120,loop:false,name:'Intro',color:'#CC3344',chords:[
      {name:'C',start:360,end:1080},{name:'D',start:1080,end:2040},{name:'G',start:2520,end:3480},
    ]});
    const notes=sourceOf(out,'r0').notes;
    expect(notes.map(n=>n.tick-out.regions[0].offset)).toEqual([0,480,600,960,1440,1560,2280]);
    expect(notes.at(-1)).toMatchObject({duration:900,instrumentId:'pling'});
    expect(out.regions[1]).toMatchObject({start:0,length:1920,chords:[{name:'A',start:0,end:1440},{name:'G',start:1440,end:1920}]});
    expect(sourceOf(out,'r2').notes.map(n=>[n.tick,n.velocity,n.duration])).toEqual([[840,.7,180],[840,.6,360]]);
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
    expect(exportNbs(out,5,8).bytes).toEqual(exportNbs(p,5,8).bytes);
    const reopened=openNbsx(saveNbsx(out));
    expect(reopened.regions).toEqual(out.regions);
    expect(timeline(reopened)).toEqual(timeline(p));
    expect(reopened.tempos).toEqual(p.tempos);
    expect(reopened.timeSignatures).toEqual(p.timeSignatures);
    expect(reopened.cycle).toEqual(p.cycle);
  });
  it('preserves the actual note versus Program Change order in the serialized first tick of a cropped start',()=>{
    const p=lesson(),out=join(p);
    const firstTick=(doc:Project)=>{
      const events=parseMidi(exportMidi(doc).bytes).tracks[1];
      let tick=0;
      return events.flatMap(e=>{
        tick+=e.deltaTime;
        if (tick!==0) return [];
        return e.type==='noteOn' ? ['on:'+e.noteNumber] : e.type==='programChange' ? ['pc:'+e.programNumber] : [];
      });
    };
    expect(firstTick(p)).toEqual(['on:62','pc:0']);
    expect(firstTick(out)).toEqual(firstTick(p));
    const incorrectlyRebased=produce(out,d=>{
      const r=d.regions[0],pt=sourceOf(d,'r0');
      for(const n of pt.notes) n.tick-=r.offset;
      pt.length-=r.offset;
      for(const c of r.chords!){c.start-=r.offset;c.end-=r.offset;}
      r.offset=0;
    });
    expect(timeline(incorrectlyRebased)).toEqual(timeline(p)); // onset-only checks would miss this
    expect(firstTick(incorrectlyRebased)).toEqual(['pc:0','on:62']);
  });
  it('joins independent split halves back into one without doubling a sustained note or repeating its chord',()=>{
    const p=createProject();
    p.patterns[0].notes=[newNote(360,60,2400),newNote(1920,64,120),newNote(3120,65,360)];
    p.regions[0].chords=[{name:'G',start:0,end:3840}];
    const split=produce(p,d=>{splitRegionGroup(d,new Set([p.regions[0].id]),1920);});
    expect(split.regions).toHaveLength(2);
    const out=join(split,split.regions.map(r=>r.id));
    expect(out.patterns).toHaveLength(1);
    expect(out.regions[0]).toEqual({...p.regions[0],patternId:out.patterns[0].id});
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
  });
  it('maintains exact trigger mappings, drum delay echoes and meter seams',()=>{
    const p=lesson();
    p.tracks[1].drumPresetId='kit';p.tracks[1].muted=true;
    p.tracks[1].delay={...createDefaultDelay(),enabled:true};
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'m',trigger:65,notes:[
      {id:'hit',instrumentId:'snare',midi:66,offsetBeats:.25,durationBeats:.25,velocity:.6},
    ]}]}];
    const out=join(p);
    expect(out.tracks).toBe(p.tracks);
    expect(out.drumPresets).toBe(p.drumPresets);
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
  });
  it('keeps an early name even when source and selection order are reversed, and accepts a distant cropped loop',()=>{
    const p=lesson();
    [p.regions[1],p.regions[0]]=[p.regions[0],p.regions[1]];
    p.regions[1].offset+=960*1e7;
    const out=join(p);
    expect(out.regions[0].name).toBe('Intro');
    expect(timeline(out)).toEqual(timeline(p));
    expect(exportMidi(out).bytes).toEqual(exportMidi(p).bytes);
  });
  it('refuses protected, stale, hidden, conflicting, excessive, or unrelated-track selections atomically',()=>{
    const p=lesson(), before=structuredClone(p), ids=new Set(selected), plan=planRegionJoin(p,ids);
    expect(()=>join(p,['r0'])).toThrow(/两个/);
    expect(()=>join(p,['r0','r3'])).toThrow(/不会混/);
    expect(()=>join(p,[...selected,'missing'])).toThrow(/失效/);
    for(const id of ['r4','r5'])expect(()=>join(p,[...selected,id])).toThrow(/锁定|隐藏|折叠/);
    expect(()=>planRegionJoin(p,ids,'guitar')).toThrow(/隐藏/);
    expect(()=>produce(p,d=>{d.regions[0].start++;commitRegionJoin(d,plan,true);})).toThrow(/已变化/);
    expect(p).toEqual(before);
    p.regions[3].chords![0].name='D';
    expect(()=>join(p)).toThrow(/和弦标记冲突/);
    p.regions[3].chords=undefined;
    p.regions[0].length=1e12;
    expect(()=>join(p)).toThrow(/25 万/);
    p.regions[0].start=500;
    expect(()=>join(p)).toThrow(/时间范围/);
  });
  it('does not hide a third clip located inside a would-be gap',()=>{
    const p=lesson();
    p.regions.push({id:'extra',trackId:'t0',patternId:'own',start:1800,length:120,loop:false,offset:0});
    expect(()=>join(p)).toThrow(/未选的同轨片段/);
    p.regions.at(-1)!.start=3120;
    expect(timeline(join(p))).toEqual(timeline(p));
  });
  it('rejects archived routing, raw controllers, and original note order metadata even outside an affected selection',()=>{
    const archive=importMidi(expressionFixture(),'controls.mid').project;
    archive.regions.push({...archive.regions[0],id:'duplicate',start:7200});
    expect(()=>join(archive,[archive.regions[0].id,'duplicate'])).toThrow(/路由或控制/);
    const p=lesson();
    p.patterns[2].midiEvents=archive.patterns[0].midiEvents;
    expect(()=>join(p)).toThrow(/路由或控制/);
    delete p.patterns[2].midiEvents;
    p.patterns[4].notes[0].midiSource={onOrder:11,offOrder:12,releaseVelocity:28};
    // An unrelated row must not block these independent edits.
    expect(join(p).patterns.find(pt=>pt.id==='own')).toBe(p.patterns[4]);
    p.regions.push({id:'other',trackId:'t0',patternId:'own',start:4000,length:300,loop:false,offset:0});
    expect(()=>join(p)).toThrow(/路由或控制/);
  });
  it('rejects a join that would change simultaneous note ordering rather than deduplicating it',()=>{
    const p=lesson();
    [p.regions[2],p.regions[3]]=[p.regions[3],p.regions[2]];
    const before=structuredClone(p);
    expect(()=>join(p)).toThrow(/同刻 MIDI/);
    expect(p).toEqual(before);
  });
  it('handles multiple empty regions without consuming an unrelated orphan pattern or mutating the original source',()=>{
    const p=lesson();
    p.patterns[2].notes=[];p.patterns[3].notes=[];
    p.patterns.push({id:'orphan',name:'Kept',notes:[],length:480});
    const out=join(p,['r3','r2'],false);
    expect(sourceOf(out,'r2').notes).toEqual([]);
    expect(out.patterns.find(pt=>pt.id==='orphan')).toBe(p.patterns.at(-1));
    expect(p.regions).toHaveLength(7);
  });
});
