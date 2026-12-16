import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { openNbsx,saveNbsx } from '../src/core/container';
import { createProject,newTrack,newNote } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import { ProjectSession } from '../src/core/session/session';
import { openShapeSource,planNoteShape } from '../src/core/note-shape';
import { commitOutputShape } from '../src/core/note-shape-output';
import { velocityTransfer, type DynamicsCommand } from '../src/core/velocity-dynamics';
import type { Project } from '../src/core/types';

const normal:DynamicsCommand={kind:'dynamics',ratio:1,pivot:.64,lower:0,upper:1};
const n=(tick:number,midi:number,velocity:number)=>({...newNote(tick,midi,120),velocity});
const live=(p:Project)=>new Set(p.tracks.map(t=>t.id));
function single(p:Project,ids=new Set(p.patterns[0].notes.map(n=>n.id))) {
  return openShapeSource(p,p.regions[0].id,ids,live(p));
}
function score() {
  const p=createProject();
  p.patterns[0].notes=[n(0,60,.1),n(0,64,.5),n(0,67,.9),n(0,69,0)];
  p.tracks.push(newTrack('B',1,'harp'));
  p.regions.push({...p.regions[0],id:'r2',trackId:p.tracks[1].id,patternId:'p2',start:720,offset:240,length:960});
  p.patterns.push({...p.patterns[0],id:'p2',notes:[n(0,48,.8),n(240,66,.3),
    {...n(480,62,.7),muted:true,pan:.2,midiSource:{onOrder:28,offOrder:29,releaseVelocity:63}},n(1200,63,.4)]});
  return p;
}

describe('Velocity dynamics on note values, not channel volume',()=>{
  it('leaves all positive input unchanged in bypass, including sub-MIDI values',()=>{
    const p=score();p.patterns[0].notes.push(n(0,70,.001));
    const plan=planNoteShape(single(p),normal);
    expect(plan.changes.size).toBe(0);
    expect(plan.clamped).toBe(0);
    expect(commitOutputShape(p,plan)).toBe(false);
    const f=velocityTransfer(normal);
    for (let i=0;i<=127;i++) expect(f(i/127)).toEqual({value:i/127,limited:false});
  });
  it('works on a single chord, preserving attack time, release, metadata and silence',()=>{
    const p=score(),s=single(p);
    const plan=planNoteShape(s,{...normal,ratio:0,pivot:.75});
    expect(plan.changes.size).toBe(3);
    expect(s.silent).toBe(1);
    const shaped=produce(p,d=>{commitOutputShape(d,plan);});
    expect(shaped.patterns[0].notes).toEqual(p.patterns[0].notes.map(n=>({...n,velocity:n.velocity===0?0:.75})));
    expect(shaped.patterns[1]).toEqual(p.patterns[1]);
    expect(shaped.tracks).toEqual(p.tracks);
  });
  it('retains a monotone curve and protects positive attacks during expansion and limiting',()=>{
    const f=velocityTransfer({...normal,ratio:2,pivot:.5,lower:.12,upper:.87});
    expect(f(0)).toEqual({value:0,limited:false});
    expect(f(.1)).toEqual({value:.12,limited:true});
    expect(f(.5)).toEqual({value:.5,limited:false});
    expect(f(.8)).toEqual({value:.87,limited:true});
    const g=velocityTransfer({...normal,ratio:2,pivot:.5});
    expect(g(.0001)).toEqual({value:.0001,limited:true});
    expect(g(.2)).toEqual({value:1/127,limited:true});
    for (const fn of [f,g]) {
      let prev=0;
      for(let i=1;i<=4096;i++) {
        const {value}=fn(i/4096);
        expect(value>0 && value<=1 && value>=prev).toBe(true);prev=value;
      }
    }
  });
  it('limits only selected notes and counts only clipped levels, not chord positions',()=>{
    const p=score(),notes=p.patterns[0].notes;
    const source=single(p,new Set([notes[0].id,notes[2].id,notes[3].id]));
    const plan=planNoteShape(source,{...normal,lower:.24,upper:.43});
    expect(plan.clamped).toBe(2);
    expect(plan.changes).toEqual(new Map([[notes[0].id,.24],[notes[2].id,.43]]));
    const after=produce(p,d=>{commitOutputShape(d,plan);});
    expect(after.patterns[0].notes[1]).toEqual(notes[1]);
    expect(after.patterns[0].notes[3]).toEqual(notes[3]);
  });
  it('writes only concrete selected occurrences in different cropped patterns in one transaction',()=>{
    const p=score(),session=new ProjectSession(p),id=p.regions[0].id;
    const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),id,live(p))!;
    const source=openShapeSource(p,id,new Set(roll.byId.keys()),live(p),roll);
    expect(source.selected.map(h=>h.tick)).toEqual([0,0,0,720,960]);
    const plan=planNoteShape(source,{...normal,ratio:.5,pivot:.5});
    const revision=session.revision;
    session.transact({origin:'user',label:'dynamics'},d=>{commitOutputShape(d,plan);});
    expect(session.revision).toBe(revision+1);
    const saved=openNbsx(saveNbsx(session.project));
    const v=saved.patterns.flatMap(p=>p.notes.map(n=>n.velocity));
    expect(v).toHaveLength(8);
    [.3,.5,.7,0,.8,.4,.6,.4].forEach((value,i)=>expect(v[i]).toBeCloseTo(value,12));
    const strip=(p:Project)=>p.patterns.flatMap(pt=>pt.notes.map(({velocity,...n})=>n));
    expect(strip(saved)).toEqual(strip(p));
    expect(saved.regions).toEqual(p.regions);
    expect(saved.tracks).toEqual(p.tracks);
    session.undo();expect(session.project).toEqual(p);
    session.redo();expect(session.project.patterns).toEqual(saved.patterns);
  });
  it('rejects stale scope, silent-only, hidden, locked, looped or shared notes and forged maps',()=>{
    const p=score(),notes=p.patterns[0].notes;
    const plan=planNoteShape(single(p),{...normal,ratio:.4});
    expect(()=>commitOutputShape({...p},plan)).toThrow(/变化/);
    expect(()=>commitOutputShape(p,{...plan,changes:new Map([[notes[0].id,.1]])})).toThrow(/变化/);
    expect(()=>planNoteShape(single(p,new Set([notes[3].id])),normal)).toThrow(/大于零/);
    expect(()=>openShapeSource(p,p.regions[0].id,new Set([notes[0].id]),new Set())).toThrow(/隐藏/);
    p.tracks[0].locked=true;
    expect(()=>single(p)).toThrow(/锁定/);
    p.tracks[0].locked=false;p.regions[0].loop=true;
    expect(()=>single(p)).toThrow(/循环/);
    p.regions[0].loop=false;p.regions.push({...p.regions[0],id:'other',start:10000});
    expect(()=>single(p)).toThrow(/共享/);
  });
  it('does not silently coerce invalid input or incomplete limits',()=>{
    for (const bad of [{ratio:-.1},{ratio:2.1},{pivot:0},{pivot:1.1},{upper:0},{lower:.5,upper:.49},
      {upper:Infinity},{lower:-1},{ratio:NaN}]) expect(()=>velocityTransfer({...normal,...bad})).toThrow();
    for(const value of [-.1,NaN,1.01]) expect(()=>velocityTransfer(normal)(value)).toThrow();
  });
});
