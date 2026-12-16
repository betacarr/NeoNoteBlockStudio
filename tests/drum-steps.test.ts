import { describe, expect, it } from 'vitest';
import { createProject, newNote, newTrack, renderNoteEvents } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx, saveNbsx } from '../src/core/container';
import { createTempoMap } from '../src/core/time';
import {
  commitDrumSteps, draftNotes, drumPage, openDrumSource, paintDrumSteps, stepKey, stepNote, stepPreview, stepRates,
  type StepDraft,
} from '../src/core/drum-steps';

function fixture() {
  const p = createProject('Drum grid');
  p.tracks[0].drumPresetId='kit';
  p.drumPresets=[{id:'kit',name:'Kit',mappings:[
    {id:'a',trigger:36,notes:[{id:'kick-child',midi:66,instrumentId:'basedrum',offsetBeats:0,durationBeats:.125,velocity:.8}]},
    {id:'b',trigger:42,name:'闭镲',notes:[
      {id:'hh',midi:70,instrumentId:'snare',offsetBeats:0,durationBeats:.1,velocity:1},
      {id:'hh2',midi:67,instrumentId:'snare',offsetBeats:.125,durationBeats:.125,velocity:.25},
    ]}]}];
  p.patterns[0].length=p.regions[0].length=p.ppq*4;
  const ids = new Set([p.regions[0].id]);
  return {p,ids,open:()=>openDrumSource(p,ids)};
}
const empty:StepDraft=new Map();

describe('step recording without a new project format',()=>{
  it('adds, removes and re-accents positions without rewriting their mapped sounds',()=>{
    const {p,open}=fixture();
    const s=open(), page=drumPage(s,0,16);
    const fill=paintDrumSteps(s,empty,page,42,[0,2,4,6,8,10,12,14],'add');
    const erase=paintDrumSteps(s,fill,page,42,[2],'erase');
    const strong=paintDrumSteps(s,erase,page,42,[0],'accent');
    const mix=paintDrumSteps(s,strong,page,42,[4],'velocity',.37);
    const final=paintDrumSteps(s,mix,page,36,[0,8],'add');
    expect(fill.size).toBe(8);expect(erase.size).toBe(7);expect(final.size).toBe(9);
    expect(stepNote(s,final,42,0)?.velocity).toBe(1);
    expect(stepNote(s,final,42,960)?.velocity).toBe(.37);
    const preview=stepPreview(s,final,page);
    expect(renderNoteEvents(preview).notes.filter(n=>n.effectiveInstrument==='snare')).toHaveLength(14);
    expect(p.patterns[0].notes).toEqual([]);
    const session=new ProjectSession(p), revision=session.revision;
    session.transact({origin:'user',label:'steps'},d=>{commitDrumSteps(d,s,final);});
    expect(session.revision).toBe(revision+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.drumPresets).toEqual(p.drumPresets);
    expect(saved.regions).toEqual(p.regions);
    expect(saved.patterns[0].notes).toEqual(draftNotes(s,final));
    expect(renderNoteEvents(saved).notes.map(n=>[n.midi,n.absoluteTick,n.velocity]))
      .toEqual(renderNoteEvents(preview).notes.map(n=>[n.midi,n.absoluteTick,n.velocity]));
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns[0].notes).toEqual(saved.patterns[0].notes);
  });
  it('preserves edited source metadata, off-grid hits, unisons, pan and release order',()=>{
    const {p,open}=fixture();
    const old={...newNote(0,42,117),pan:.42,detune:10,velocity:.63,midiSource:{onOrder:1,offOrder:8,releaseVelocity:21}};
    p.patterns[0].notes=[old,newNote(85,42,129),newNote(240,42,40),newNote(240,42,42)];
    const s=open(), page=drumPage(s,0,16);
    const cleared=paintDrumSteps(s,empty,page,42,[0,1],'erase');
    expect(cleared.size).toBe(1);
    expect(draftNotes(s,cleared)).toEqual(p.patterns[0].notes.slice(1));
    const restored=paintDrumSteps(s,cleared,page,42,[0],'add');
    expect(restored.size).toBe(0);
    const changed=paintDrumSteps(s,restored,page,42,[0,1],'velocity',.2);
    expect(draftNotes(s,changed)).toEqual([{...old,velocity:.2},...p.patterns[0].notes.slice(1)]);
    expect(paintDrumSteps(s,changed,page,42,[0,1],'add')).toBe(changed);
    expect(commitDrumSteps(p,s,restored)).toBe(false);
  });
  it('uses one absolute grid across odd PPQ, triplets, pickup bars and meter changes',()=>{
    const {p,open}=fixture();
    p.ppq=101;p.timeSignatures=[{tick:0,numerator:7,denominator:8},{tick:850,numerator:3,denominator:8}];
    p.patterns[0].length=p.regions[0].length=1000;
    const s=open();
    for(const rate of stepRates) {
      let at:number|undefined=0;
      const ticks:number[]=[];
      while(at!==undefined){
        const page=drumPage(s,at,rate);
        expect(page.end).toBeGreaterThan(at);
        for(const c of page.columns.filter(c=>c.editable)){
          ticks.push(c.tick);expect(c.duration).toBeGreaterThan(0);
          expect(c.tick).toBe(s.meter.quantize(c.tick,p.ppq*4/rate,100,50));
          expect(c.tick+c.duration).toBeLessThanOrEqual(page.end);
        }
        if(page.previous!==undefined)expect(drumPage(s,page.previous,rate).next).toBe(page.start);
        at=page.next;
      }
      expect(ticks).toEqual([...new Set(ticks)].sort((a,b)=>a-b));
      expect(ticks).toContain(850);expect(ticks[0]).toBe(0);
    }
    expect(drumPage(s,0,16).columns).toHaveLength(14);
    expect(drumPage(s,850,16).columns).toHaveLength(6);
  });
  it('does not grow cropped regions; shifts local time and clips only newly painted durations',()=>{
    const {p,open}=fixture();
    Object.assign(p.regions[0],{start:100,length:1500,offset:222});
    p.patterns[0].notes=[newNote(221,36,30),newNote(1722,42,20)];
    const s=open(), page=drumPage(s,0,16);
    expect(page.columns[0].editable).toBe(false);
    expect(page.columns[1]).toMatchObject({tick:240,local:362,editable:true});
    expect(page.columns[6]).toMatchObject({tick:1440,local:1562,duration:160});
    expect(page.columns[7].editable).toBe(false);
    expect(()=>paintDrumSteps(s,empty,page,36,[1,7],'add')).toThrow(/范围/);
    const draft=paintDrumSteps(s,empty,page,36,[1,6],'add');
    const result=stepPreview(s,draft,page);
    expect(result.patterns[0].notes.map(n=>n.tick)).toEqual([140,1340]);
    expect(commitDrumSteps(p,s,draft)).toBe(true);
    expect(p.regions[0]).toMatchObject({start:100,length:1500,offset:222});
    expect(p.patterns[0].notes.map(n=>n.tick)).toEqual([221,1722,362,1562]);
  });
  it('honors page-start tempo and a mid-page tempo change for dry and sequenced subhits',()=>{
    const {p,open}=fixture();p.regions[0].length=p.patterns[0].length=8*p.ppq;
    p.tempos=[{tick:0,bpm:90},{tick:3*p.ppq,bpm:120},{tick:6*p.ppq,bpm:150}];
    const s=open(), page=drumPage(s,5*p.ppq,16);
    const draft=paintDrumSteps(s,empty,page,42,[0,12],'add');
    const preview=stepPreview(s,draft,page), tempo=createTempoMap(preview);
    const out=renderNoteEvents(preview).notes;
    expect(out.map(n=>+tempo.seconds(n.absoluteTick).toFixed(4))).toEqual([0,.0625,1.4,1.45]);
    expect(out.map(n=>n.velocity)).toEqual([.8,.2,.8,.2]);
    expect(stepPreview(s,draft,page,36).patterns[0].notes).toHaveLength(1);
    expect(()=>stepPreview(s,empty,page)).toThrow(/暂无/);
  });
  it('rejects empty, mixed, hidden, locked, looped or shared targets before editing',()=>{
    const {p,ids,open}=fixture();
    expect(()=>openDrumSource(p,new Set())).toThrow(/一个鼓组/);
    expect(()=>openDrumSource(p,new Set([...ids,'other']))).toThrow(/一个鼓组/);
    expect(()=>openDrumSource(p,ids,new Set())).toThrow(/隐藏/);
    p.tracks[0].locked=true;expect(open).toThrow(/锁定/);p.tracks[0].locked=false;
    p.regions[0].loop=true;expect(open).toThrow(/循环/);p.regions[0].loop=false;
    p.tracks.push({...newTrack('linked'),locked:true});
    p.regions.push({...p.regions[0],id:'linked',trackId:p.tracks[1].id});
    expect(open).toThrow(/共用/);p.regions.pop();
    p.tracks[0].drumPresetId=undefined;expect(open).toThrow(/映射/);
  });
  it('preflights unmapped and excessively dense playback instead of skipping triggers or exploding a page',()=>{
    const {p,open}=fixture();
    p.patterns[0].notes=[newNote(0,57)];
    let s=open();expect(()=>stepPreview(s,empty,drumPage(s,0,16))).toThrow(/MIDI 57/);
    p.patterns[0].notes=Array.from({length:257},()=>newNote(0,36));
    const hits=p.drumPresets![0].mappings[0].notes;
    p.drumPresets![0].mappings[0].notes=Array.from({length:256},(_,i)=>({...hits[0],id:'child-'+i}));
    s=open();expect(()=>stepPreview(s,empty,drumPage(s,0,16))).toThrow(/过多/);
    expect(p.patterns[0].notes).toHaveLength(257);
  });
  it('rejects invalid or stale strokes atomically',()=>{
    const {p,open}=fixture(), s=open(), page=drumPage(s,0,16);
    expect(()=>paintDrumSteps(s,empty,page,41,[0],'add')).toThrow(/有效/);
    expect(()=>paintDrumSteps(s,empty,page,36,[16],'add')).toThrow(/超出/);
    expect(()=>paintDrumSteps(s,empty,page,36,[0],'velocity',NaN)).toThrow(/力度/);
    const invalid=new Map([[stepKey(36,3800),newNote(3800,36,100)]]);
    expect(()=>commitDrumSteps(p,s,invalid)).toThrow(/超出/);
    const draft=paintDrumSteps(s,empty,page,36,[0],'add');
    const changed=structuredClone(p); changed.patterns[0].notes=[newNote(120,36,120)];
    expect(()=>commitDrumSteps(changed,s,draft)).toThrow(/变化/);
    expect(changed.patterns[0].notes.map(n=>n.tick)).toEqual([120]);
    p.regions[0].loop=true;expect(()=>commitDrumSteps(p,s,draft)).toThrow(/循环/);
    p.regions[0].loop=false;p.tracks[0].locked=true;expect(()=>commitDrumSteps(p,s,draft)).toThrow(/锁定/);
    expect(p.patterns[0].notes).toEqual([]);
  });
});
