import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { openNbsx,saveNbsx } from '../src/core/container';
import { newTrack, createProject, newNote } from '../src/core/project';
import { projectMultiRoll } from '../src/core/multi-roll';
import { ProjectSession } from '../src/core/session/session';
import { commitNoteShape, openShapeSource, planNoteShape } from '../src/core/note-shape';
import { nearestAttack, attackTicks, MAX_VELOCITY_ANCHORS, velocityInterpolator } from '../src/core/velocity-contour';

const note=(tick:number,velocity=.5,midi=60)=>({...newNote(tick,midi,110),velocity});
function fixture() {
  const p=createProject();
  p.tempos=[{tick:0,bpm:120},{tick:800,bpm:90}];
  p.tracks=[newTrack('A',0,'harp'),newTrack('B',1,'harp')];
  p.patterns=[
    {name:'Early',id:'p0',length:1920,notes:[note(0),note(1080,.25,64),note(120),note(360),note(1080,.91),note(1340,0)]},
    {name:'Late',id:'p1',length:3840,notes:[note(0),note(180),note(660),note(1140),note(1980),note(3060)]},
  ];
  p.regions=[
    {id:'r0',trackId:p.tracks[0].id,patternId:'p0',start:0,offset:120,length:1920,loop:false},
    {id:'r1',trackId:p.tracks[1].id,patternId:'p1',start:960,offset:180,length:2880,loop:false},
  ];
  return p;
}
function source(p=fixture(),primary='r0') {
  const visible=new Set(p.tracks.map(t=>t.id));
  const roll=projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),primary,visible)!;
  return openShapeSource(p,primary,new Set(roll.byId.keys()),visible,roll);
}
const points=[{tick:0,delta:-.2},{tick:960,delta:.3},{tick:1920,delta:-.1},{tick:2760,delta:0}];
const cmd={kind:'contour',points} as const;

describe('relative velocity contour',()=>{
  it('snaps nearest attacks including ties, dense fractional values and bounds, never by note index',()=>{
    const ticks=attackTicks([0,.125,.25,.25,180,180,400].map(tick=>({tick})));
    expect(ticks).toEqual([0,.125,.25,180,400]);
    expect([-500,0,.0625,.125,.249,100,290,290.001,800].map(n=>nearestAttack(ticks,n))).toEqual([0,0,0,1,2,3,3,4,4]);
    expect(()=>nearestAttack([],0)).toThrow();
    expect(()=>nearestAttack(ticks,NaN)).toThrow();
    const f=velocityInterpolator(ticks,[{tick:0,delta:0},{tick:.25,delta:.8},{tick:400,delta:-.1}]);
    expect(f(.125)).toBeCloseTo(.4);expect(f(.25)).toBeCloseTo(.8);expect(f(400)).toBeCloseTo(-.1);
  });
  it('interpolates by absolute tick across cropped clips, ignoring tempo, note order and primary selection',()=>{
    const p=fixture(), s=source(p), plan=planNoteShape(s,cmd);
    expect(attackTicks(s.selected)).toEqual([0,240,960,1440,1920,2760]);
    expect(plan.points).toEqual(planNoteShape(source(p,'r1'),cmd).points);
    expect(s.silent).toBe(1); expect(plan.clamped).toBe(1);
    const after=produce(p,d=>{commitNoteShape(d,plan);});
    for (const [i,expected] of [[.5,.34,.3,.425,1,0],[.5,.59,.6,.4,.5,.5]].entries()) {
      after.patterns[i].notes.forEach((n,j)=>{
        expect(n.velocity).toBeCloseTo(expected[j]);
        expect({...n,velocity:0}).toEqual({...p.patterns[i].notes[j],velocity:0});
      });
    }
    expect(after.regions).toEqual(p.regions);expect(after.tempos).toEqual(p.tempos);
  });
  it('never changes a nonselected note of the same chord, a silent note, or the original source metadata',()=>{
    const p=createProject(), a={...note(0),midiSource:{onOrder:1,offOrder:4,releaseVelocity:31}};
    const b=note(0,.99,63), c=note(240,0), d=note(480,.1);
    p.patterns[0].notes=[a,b,c,d];
    const s=openShapeSource(p,p.regions[0].id,new Set([a.id,c.id,d.id]),new Set([p.tracks[0].id]));
    const plan=planNoteShape(s,{kind:'contour',points:[{tick:0,delta:.25},{tick:480,delta:-.6}]});
    const after=produce(p,draft=>{commitNoteShape(draft,plan);});
    const result=after.patterns[0].notes;
    expect(result[0]).toEqual({...a,velocity:.75});
    expect(result[1]).toEqual(b);expect(result[2]).toEqual(c);
    expect(result[3].velocity).toBeCloseTo(1/127);
  });
  it('uses a single history step, persists velocities in an ordinary NBSX and rejects stale project commits',()=>{
    const p=fixture(), plan=planNoteShape(source(p),cmd), session=new ProjectSession(p);
    expect(()=>commitNoteShape(structuredClone(p),plan)).toThrow(/变化/);
    const rev=session.revision;
    session.transact({origin:'user',label:'curve'},draft=>{commitNoteShape(draft,plan);});
    expect(session.revision).toBe(rev+1);
    const saved=openNbsx(saveNbsx(session.project));
    expect(saved.patterns).toEqual(session.project.patterns);
    expect(saved.tracks).toEqual(p.tracks); expect(saved.regions).toEqual(p.regions);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toEqual(saved.patterns);
  });
  it('keeps a flat zero contour out of history; two controls match the original linear ramp',()=>{
    const p=fixture(),s=source(p), before=structuredClone(p);
    const idle=planNoteShape(s,{kind:'contour',points:points.map(x=>({...x,delta:0}))});
    expect(commitNoteShape(p,idle)).toBe(false);expect(p).toEqual(before);
    const a=planNoteShape(s,{kind:'contour',points:[points[0],points[3]]});
    const b=planNoteShape(s,{kind:'ramp',curve:'linear',start:-.2,end:0});
    expect(a.changes).toEqual(b.changes);expect(a.points).toEqual(b.points);
  });
  it('rejects invalid or out-of-order controls before writing, with no implicit note insertion',()=>{
    const p=fixture(),s=source(p),before=structuredClone(p);
    for (const bad of [[],[points[0]],points.slice(1),points.slice(0,-1),
      [points[0],points[1],points[1],points[3]],[points[0],points[2],points[1],points[3]],
      ...[NaN,Infinity,-1,120,900,2761].map(tick=>[points[0],{tick,delta:0},points[3]]),
      ...[NaN,Infinity,-1.01,4].map(delta=>[points[0],{tick:960,delta},points[3]])])
      expect(()=>planNoteShape(s,{kind:'contour',points:bad})).toThrow();
    const many=Array.from({length:MAX_VELOCITY_ANCHORS+1},(_,tick)=>({tick,delta:0}));
    expect(()=>velocityInterpolator(attackTicks(many),many)).toThrow(/64/);
    expect(()=>velocityInterpolator([0],[])).toThrow(/至少/);
    expect(p).toEqual(before);
  });
  it('keeps the existing protection against aliases, loops, locked tracks and hidden selections',()=>{
    const p=fixture();
    p.tracks[1].locked=true;expect(()=>source(p)).toThrow(/锁定/);p.tracks[1].locked=false;
    p.regions[1].loop=true;expect(()=>source(p)).toThrow(/循环/);p.regions[1].loop=false;
    p.regions.push({...p.regions[1],id:'alias',start:5000});
    expect(()=>source(p)).toThrow(/共享/);
    expect(()=>openShapeSource(p,'r0',new Set([p.patterns[0].notes[2].id]),new Set())).toThrow(/隐藏/);
  });
  it('samples all 20000 onsets with 64 anchors over a long score, preserving subpixel attacks',()=>{
    const p=createProject(), length=20000;
    p.patterns[0].length=p.regions[0].length=length;
    p.patterns[0].notes=Array.from({length},(_,i)=>note(i,.35,54+i%20));
    const s=openShapeSource(p,p.regions[0].id,new Set(p.patterns[0].notes.map(n=>n.id)),new Set([p.tracks[0].id]));
    const points=Array.from({length:MAX_VELOCITY_ANCHORS},(_,i)=>({tick:Math.round(i*(length-1)/63),delta:i%2?.2:.05}));
    const plan=planNoteShape(s,{kind:'contour',points});
    expect(plan.points).toHaveLength(length);expect(plan.changes.size).toBe(length);
    for (const {tick,delta} of points) expect(plan.points[tick].afterHigh).toBeCloseTo(.35+delta);
  });
});
