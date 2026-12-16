import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import midiFile from 'midi-file';
import { openNbsx, saveNbsx } from '../src/core/container';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { projectMultiRoll } from '../src/core/multi-roll';
import { exportArchivedMidi } from '../src/core/midi-export';
import { commitNoteShape, openShapeSource, planNoteShape, type ShapeCommand } from '../src/core/note-shape';
import type { Project } from '../src/core/types';

const n=(tick:number, midi=60, duration=240,velocity=.6)=>({...newNote(tick,midi,duration),velocity});
const live=(p:Project)=>new Set(p.tracks.map(t=>t.id));
const ramp={kind:'ramp',start:-.2,end:.2,curve:'linear'} as const;
const trim={kind:'trim',gap:8,following:'roll'} as const;
function single(p:Project, ids=new Set(p.patterns[0].notes.map(n=>n.id))) {
  return openShapeSource(p,p.regions[0].id,ids,live(p));
}
function fixture() {
  const p=createProject();
  p.tracks=[newTrack('First',0,'harp'),newTrack('Second',1,'harp')];
  p.tempos=[{tick:0,bpm:120},{tick:800,bpm:90}];
  p.regions=[0,1,0].map((track,i)=>({
    id:'r'+i,trackId:p.tracks[track].id,patternId:'p'+i,start:[120,600,1080][i],length:960,offset:[100,240,0][i],loop:false,
  }));
  p.patterns=p.regions.map((r,i)=>({id:r.patternId,name:'P'+i,length:1920,notes:[
    [n(20),n(580,60,720),n(100,60,720),n(100,68,300,.4),n(1200)],
    [n(240),n(720,64,60,.35)],
    [n(0),n(480,60,120,.9)],
  ][i]}));
  return p;
}
function multi(p:Project,primary='r1') {
  const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primary,live(p))!;
  return openShapeSource(p,primary,new Set(roll.byId.keys()),live(p),roll);
}

describe('arrangement-time note shaping',()=>{
  it('shares a ramp across absolute, cropped onsets and preserves a chord and original local order',()=>{
    const p=fixture(), s=multi(p), plan=planNoteShape(s,ramp);
    expect(plan.points.map(n=>n.tick)).toEqual([120,600,1080,1560]);
    expect(plan.clamped).toBe(1);
    const after=produce(p,d=>{commitNoteShape(d,plan);});
    expect(after.regions).toEqual(p.regions);
    expect(after.patterns[0].notes[0]).toEqual(p.patterns[0].notes[0]);
    expect(after.patterns[0].notes[4]).toEqual(p.patterns[0].notes[4]);
    const notes=after.patterns[0].notes;
    expect(notes[1].velocity).toBeCloseTo(.6-.2/3);
    expect(notes[2].velocity-notes[3].velocity).toBeCloseTo(.2);
    expect(after.patterns[1].notes[0].velocity).toBeCloseTo(notes[1].velocity);
    expect(after.patterns[1].notes[1].velocity).toBeCloseTo(.35+.2/3);
    expect(after.patterns[2].notes[1].velocity).toBe(1);
    const strip=(p:Project)=>p.patterns.flatMap(p=>p.notes.map(({velocity,...n})=>n));
    expect(strip(after)).toEqual(strip(p));
    const alt=planNoteShape(multi(p,'r2'),ramp);
    expect(alt.points).toEqual(plan.points);
    expect(alt.changes).toEqual(plan.changes);
  });
  it('limits a whole chord at once while protecting silent and very soft attacks',()=>{
    const p=createProject(), notes=[n(0,60,240,.004),n(0,64),n(80,72,240,0),n(120,63,40,.91),n(120,66,60,.3)];
    p.patterns[0].notes=notes;
    const source=single(p), plan=planNoteShape(source,{...ramp,start:-1,end:1});
    expect(source.silent).toBe(1);
    expect(plan.points).toHaveLength(2);
    expect(plan.clamped).toBe(2);
    expect(plan.changes.size).toBe(2);
    expect(plan.changes.get(notes[3].id)).toBe(1);
    expect(plan.changes.get(notes[4].id)).toBeCloseTo(.39);
    const unchanged=planNoteShape(source,{...ramp,start:0,end:0});
    expect(commitNoteShape(p,unchanged)).toBe(false);
    expect(p.patterns[0].notes).toBe(notes);
  });
  it('shapes by tick rather than note index or elapsed seconds and rounds neither the onset nor the value',()=>{
    const p=createProject();
    p.tempos=[{tick:0,bpm:60},{tick:240,bpm:240}];
    p.patterns[0].notes=[n(0),n(240),n(960)];
    const middle=p.patterns[0].notes[1];
    for (const [curve,result] of [['linear',.5],['ease-in',.425],['ease-out',.575]] as const) {
      expect(planNoteShape(single(p),{...ramp,curve}).changes.get(middle.id)).toBeCloseTo(result);
    }
  });
  it('shortens repeated pitch tails across sections without changing duration for a different voice',()=>{
    const p=fixture(), source=multi(p), plan=planNoteShape(source,trim);
    expect(plan.changes.size).toBe(2);
    expect(plan.tails).toBe(1);
    const session=new ProjectSession(p);
    const revision=session.revision;
    session.transact({origin:'user',label:'trim'},d=>{commitNoteShape(d,plan);});
    expect(session.revision).toBe(revision+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.patterns[0].notes.map(n=>n.duration)).toEqual([240,472,472,300,240]);
    expect(saved.patterns.slice(1)).toEqual(p.patterns.slice(1));
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toEqual(saved.patterns);
  });
  it('chooses either the next selected or next visible repeated note; preserves metadata and imported note-off order',()=>{
    const p=createProject(), notes=[{...n(0,60,1100),midiSource:{onOrder:1,offOrder:15,releaseVelocity:53}},
      {...n(480,60,220),midiSource:{onOrder:3,offOrder:8,releaseVelocity:12}}, n(960)];
    p.patterns[0].notes=notes;
    const s=single(p,new Set([notes[0].id,notes[2].id])), plan=planNoteShape(s,trim);
    expect(planNoteShape(s,{...trim,following:'selected'}).changes.get(notes[0].id)).toBe(952);
    expect(plan.changes.get(notes[0].id)).toBe(472);
    const after=produce(p,d=>{commitNoteShape(d,plan);});
    expect(after.patterns[0].notes.slice(1)).toEqual(notes.slice(1));
    expect(after.patterns[0].notes[0].midiSource).toEqual(notes[0].midiSource);
    const midi=midiFile.parseMidi(exportArchivedMidi(after).bytes), out=[];let tick=0;
    for(const e of midi.tracks.at(-1)!){
      tick+=e.deltaTime;if(e.type==='noteOn'||e.type==='noteOff')out.push([tick,e.type,e.velocity]);
    }
    expect(out.slice(0,4)).toEqual([[0,'noteOn',76],[472,'noteOff',53],[480,'noteOn',76],[700,'noteOff',12]]);
  });
  it('leaves accidental unison stacks, different timbres/detune, tight retriggers and nonoverlapping notes alone',()=>{
    const p=createProject();
    p.patterns[0].notes=[n(0),n(0),n(96),n(100),{...n(159),instrumentId:'bell'},{...n(166),detune:1},n(340)];
    const plan=planNoteShape(single(p),trim);
    expect(plan.changes.size).toBe(0);
    expect(plan.unisons).toBe(1);expect(plan.tight).toBe(1);
    const one=planNoteShape(single(p),{...trim,gap:1});
    expect(one.changes.size).toBe(1);
    expect(one.changes.get(p.patterns[0].notes[2].id)).toBe(3);
  });
  it.each([3,9])('never merges voices by pitch or by channel alone (other track uses channel %d)',channel=>{
    const p=fixture(); p.tracks[0].midiChannel=3;p.tracks[1].midiChannel=channel;
    p.patterns[0].notes=[n(100,60,1500),n(940,60,500)];
    p.patterns[1].notes=[n(240,60,960)];
    p.patterns[2].notes=[n(0,60,400)];
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),'r0',live(p))!;
    const target=[...roll.byId].find(([,hit])=>hit.original.id===p.patterns[0].notes[0].id)![0];
    const selected=new Set([target]);
    const s=openShapeSource(p,'r0',selected,live(p),roll);
    const plan=planNoteShape(s,trim);expect(plan.changes.get(target)).toBe(832);
    expect(planNoteShape(s,{...trim,following:'selected'}).changes.size).toBe(0);
    const out=produce(p,d=>{commitNoteShape(d,plan);});
    expect(out.patterns[0].notes[0].duration).toBe(832);
    expect(out.patterns[0].notes[1]).toEqual(p.patterns[0].notes[1]);
    expect(out.patterns.slice(1)).toEqual(p.patterns.slice(1));
    expect(out.tracks).toEqual(p.tracks);
  });
  it('does not shorten drum triggers, whose effective duration is defined in the kit',()=>{
    const p=fixture();
    p.tracks[0].drumPresetId='kit';
    const plan=planNoteShape(multi(p),trim);
    expect(plan.drum).toBe(5);expect(plan.changes.size).toBe(0);
  });
  it('blocks hidden, loop, linked, stale, out-of-clip or locked targets as a whole',()=>{
    const p=fixture();
    expect(()=>single(p)).toThrow(/裁剪/);
    const ids=new Set([p.patterns[0].notes[2].id]);
    expect(()=>openShapeSource(p,'r0',ids,new Set())).toThrow(/隐藏/);
    p.regions[0].loop=true;expect(()=>multi(p)).toThrow(/循环/);p.regions[0].loop=false;
    p.regions.push({...p.regions[0],id:'alias'});
    expect(()=>single(p,ids)).toThrow(/共享/);p.regions.pop();
    p.tracks[0].locked=true;expect(()=>multi(p)).toThrow(/锁定/);p.tracks[0].locked=false;
    const plan=planNoteShape(multi(p),trim);
    const stale=structuredClone(p);expect(()=>commitNoteShape(stale,plan)).toThrow(/变化/);
    expect(stale).toEqual(p);
    expect(()=>single(p,new Set(['invalid']))).toThrow(/变化/);
    expect(()=>planNoteShape(single(p,ids),ramp)).toThrow(/两个不同/);
  });
  it('keeps 20k selected score identities, even when impulses and edits are spread over 32 regions',()=>{
    const p=createProject();
    const count=32, length=625*120;
    p.tracks=Array.from({length:count},(_,i)=>({...newTrack('T'+i,i,'harp'),id:'t'+i}));
    p.regions=p.tracks.map((track,i)=>({id:'r'+i,trackId:track.id,patternId:'p'+i,start:0,length,offset:0,loop:false}));
    p.patterns=p.regions.map((r,i)=>({id:r.patternId,name:'P'+i,length,notes:Array.from({length:625},(_,j)=>
      ({...n(j*120,60+i%12,200,.4+(j%8)*.03),id:'t'+i+'n'+j}))}));
    const s=multi(p);
    expect(s.selected).toHaveLength(20000);
    const envelope=planNoteShape(s,ramp);
    expect(envelope.points).toHaveLength(625);
    expect(envelope.changes.size).toBe(20000-count);
    const lengths=planNoteShape(s,trim);
    expect(lengths.changes.size).toBe(20000-count);
    const after=produce(p,d=>{commitNoteShape(d,lengths);});
    expect(after.patterns.flatMap(p=>p.notes.filter(n=>n.duration===112))).toHaveLength(20000-count);
    expect(after.patterns.every(p=>p.notes.at(-1)!.duration===200)).toBe(true);
    expect(after.patterns.every((pat,i)=>pat.notes.every((n,j)=>n.id===p.patterns[i].notes[j].id))).toBe(true);
  });
  it('rejects invalid fields and forged selection changes before the first write',()=>{
    const p=fixture(),s=multi(p);
    for (const cmd of [{...trim,gap:0},{...trim,gap:Infinity},{...trim,gap:961},{...ramp,start:NaN},
      {...ramp,end:1.01},{...ramp,curve:'bad'}] as ShapeCommand[]) {
      expect(()=>planNoteShape(s,cmd)).toThrow();
    }
    const plan=planNoteShape(s,trim);
    const baseline=structuredClone(p);
    expect(()=>commitNoteShape(p,{...plan,changes:new Map([...plan.changes,['other',1]])})).toThrow(/变化/);
    expect(p).toEqual(baseline);
  });
});
