import { it, describe, expect } from 'vitest';
import { produce } from 'immer';
import { saveNbsx,openNbsx } from '../src/core/container';
import { createProject,newTrack,newNote,renderNoteEvents } from '../src/core/project';
import { openShapeSource } from '../src/core/note-shape';
import { commitTimeShape,planTimeShape,type TimeCommand } from '../src/core/note-time-shape';
import { ProjectSession } from '../src/core/session/session';
import { projectMultiRoll } from '../src/core/multi-roll';
import type { Project } from '../src/core/types';

const twice:TimeCommand={kind:'stretch',permille:500,holdLength:false};
const visible=(p:Project)=>new Set(p.tracks.map(t=>t.id));
function one(p:Project,count=p.patterns[0].notes.length) {
  return openShapeSource(p,p.regions[0].id,new Set(p.patterns[0].notes.slice(0,count).map(n=>n.id)),visible(p));
}
function score() {
  const p=createProject();
  p.tempos.push({tick:1440,bpm:60});
  p.tracks.push(newTrack('B',1,'harp'),{...newTrack('Folded',2,'harp'),midiChannel:0,muted:true});
  p.patterns[0].notes=[{...newNote(960,60,480),pan:.32,velocity:.55,midiSource:{onOrder:11,offOrder:15,releaseVelocity:64}},
    newNote(960,67,480),{...newNote(1920,61,480),muted:true},newNote(2880,64,480)];
  p.patterns.push({id:'p2',name:'B',length:3840,notes:[newNote(0,70,90),newNote(600,62,480),newNote(1560,65,480),newNote(2520,68,480)]},
    {id:'p3',name:'shadow',length:3840,notes:[newNote(480,61)]});
  p.regions.push({id:'r2',trackId:p.tracks[1].id,patternId:'p2',start:480,offset:120,length:3360,loop:false},
    {id:'r3',trackId:p.tracks[2].id,patternId:'p3',start:0,offset:0,length:3840,loop:false});
  return p;
}
function selected(p:Project,primary=p.regions[0].id) {
  const roll=projectMultiRoll(p,new Set([p.regions[0].id,'r2']),primary,visible(p))!;
  return openShapeSource(p,primary,new Set(roll.byId.keys()),visible(p),roll);
}
function apply(p:Project,command=twice) {
  return produce(p,d=>{commitTimeShape(d,planTimeShape(one(p),command),true);});
}

describe('Event List numerical timing',()=>{
  const shift:TimeCommand={kind:'events',offset:-240,gate:'offset',ticks:-120};
  it('moves a cross-clip group in project ticks while leaving local offsets and metadata intact',()=>{
    const p=score(),s=selected(p),plan=planTimeShape(s,shift);
    expect(plan.newFirst).toBe(720);
    expect(plan.changes.size).toBe(7);expect(plan.warnings.length).toBe(1);
    expect(plan.seconds).toBeCloseTo((1440-720)/1920+(3000-1440)/960);
    expect(()=>produce(p,d=>{commitTimeShape(d,plan);})).toThrow(/先核对/);
    const next=produce(p,d=>{commitTimeShape(d,plan,true);});
    expect(next.patterns[0].notes[0]).toEqual({...p.patterns[0].notes[0],tick:720,duration:360});
    expect(next.patterns[1].notes.map(n=>[n.tick,n.duration])).toEqual([[0,90],[360,360],[1320,360],[2280,360]]);
    expect(next.regions).toBe(p.regions);expect(next.tempos).toBe(p.tempos);
    expect(next.patterns[2]).toBe(p.patterns[2]);
    expect(()=>produce(next,d=>{commitTimeShape(d,plan,true);})).toThrow(/工程已变化/);
  });
  it('can unify lengths without changing start times and keeps no-ops out of history',()=>{
    const p=createProject();p.patterns[0].notes=[newNote(400,60,61),newNote(1000,60,213)];
    const a=apply(p,{...shift,offset:0,gate:'set',ticks:240});
    expect(a.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[400,240],[1000,240]]);
    expect(apply(a,{...shift,offset:0,gate:'set',ticks:240})).toBe(a);
    expect(apply(a,{...shift,offset:0,ticks:0})).toBe(a);
  });
  it('fails closed on zero velocity, new boundary crossings, noninteger and impossible duration inputs',()=>{
    const p=score(),prev=structuredClone(p);
    for (const offset of [-481,481,1.5,NaN,Infinity]) expect(()=>planTimeShape(selected(p),{...shift,ticks:0,offset})).toThrow();
    for (const ticks of [0,-1,.5,Number.MAX_SAFE_INTEGER]) expect(()=>planTimeShape(selected(p),{...shift,gate:'set',ticks})).toThrow();
    expect(()=>planTimeShape(selected(p),{...shift,ticks:-480})).toThrow(/时值/);
    expect(p).toEqual(prev);p.patterns[1].notes[1].velocity=0;
    expect(()=>planTimeShape(selected(p),shift)).toThrow(/零力度/);
  });
  it('checks a patch change between new and original attacks, including across hidden channels',()=>{
    const p=score();
    p.patterns[2].midiEvents=[{id:'program',tick:850,order:0,event:{type:'programChange',channel:0,deltaTime:0,programNumber:3}}];
    expect(()=>planTimeShape(selected(p),shift)).toThrow(/动态 MIDI/);
    p.patterns[2].midiEvents[0].tick=719;
    expect(planTimeShape(selected(p),shift).changes.size).toBe(7);
    p.patterns[2].notes=[newNote(750,60,24)];
    expect(()=>planTimeShape(selected(p),shift)).toThrow(/同通道/);
  });
});

describe('MIDI time scaling',()=>{
  it('uses one common origin across cropped regions, preserves phase and metadata, and leaves the tempo map intact',()=>{
    const p=score(),s=selected(p),plan=planTimeShape(s,twice);
    expect(plan.changes.size).toBe(7);expect(plan.muted).toBe(1);
    expect(plan.changes).toEqual(planTimeShape(selected(p,'r2'),twice).changes);
    expect(plan).toMatchObject({first:960,oldEnd:3360,end:2160,oldSeconds:2.25,seconds:1,off8:0,off12:0});
    expect(plan.warnings.join(' ')).toMatch(/变速/);
    expect(()=>commitTimeShape(p,plan)).toThrow(/核对/);
    const session=new ProjectSession(p),before=session.revision;
    session.transact({origin:'user',label:'double speed'},d=>{commitTimeShape(d,plan,true);});
    expect(session.revision).toBe(before+1);
    const changed=openNbsx(saveNbsx(session.project));
    const expected=structuredClone(p);
    for(const [i,starts] of [[0,[960,960,1440,1920]],[1,[0,600,1080,1560]]] as const)
      starts.forEach((tick,k)=>{if (tick) Object.assign(expected.patterns[i].notes[k],{tick,duration:240});});
    expect(changed.patterns).toEqual(expected.patterns);
    expect(changed.regions).toEqual(p.regions);expect(changed.tempos).toEqual(p.tempos);
    session.undo();expect(session.project).toEqual(p);session.redo();expect(session.project.patterns).toEqual(changed.patterns);
  });
  it('supports preserving duration; keeps true zeros in place, and gives an identity transform no history entry',()=>{
    const p=score();
    p.patterns[0].notes.push({...newNote(240,71,80),velocity:0});
    const plan=planTimeShape(one(p),{...twice,permille:1000});
    expect(plan.changes.size).toBe(0);expect(commitTimeShape(p,plan)).toBe(false);
    const after=apply(p,{...twice,holdLength:true});
    expect(after.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[960,480],[960,480],[1440,480],[1920,480],[240,80]]);
  });
  it('rounds shared endpoints only once and keeps note-on and note-off order hash-stable',()=>{
    const p=createProject();p.patterns[0].notes=[newNote(100,66,3),newNote(103,66,3),newNote(106,66,3)];
    const plan=planTimeShape(one(p),twice);
    expect(plan.rounded).toBe(2);expect(plan.off8).toBe(2);expect(plan.off12).toBe(2);
    const a=apply(p);
    expect(a.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[100,2],[102,1],[103,2]]);
    p.patterns[0].notes[0].midiSource={onOrder:1,offOrder:12,releaseVelocity:127};
    p.patterns[0].notes[1].midiSource={onOrder:2,offOrder:13,releaseVelocity:0};
    expect(()=>apply(p)).toThrow(/收音顺序/);
  });
  it('refuses unsafe ratios, rounded-away tails and newly merged attack positions',()=>{
    const p=createProject();p.patterns[0].notes=[newNote(100,61,8),newNote(101,65,8)];
    expect(()=>apply(p,{...twice,permille:250})).toThrow(/同一 tick/);
    p.patterns[0].notes[0].duration=1;
    expect(()=>apply(p,{...twice,permille:250})).toThrow(/归零/);
    for(const permille of [NaN,Infinity,0,249,4001,566.5])expect(()=>apply(p,{...twice,permille})).toThrow(/25%/);
  });
  it('never expands a source or clip or touches cropped material to make a phrase fit',()=>{
    const p=score(),before=structuredClone(p);
    expect(()=>planTimeShape(selected(p),{...twice,permille:2000})).toThrow(/边界/);
    expect(p).toEqual(before);
    p.patterns[1].length=2880;
    expect(()=>planTimeShape(selected(p),twice)).toThrow(/边界/);
    p.patterns[1].length=3840;p.regions[1].length=2640;
    expect(()=>planTimeShape(selected(p),twice)).toThrow(/边界/);
  });
  it('checks hidden MIDI and muted note collisions without penalizing unrelated channels or a static setup',()=>{
    const p=score();
    p.patterns[2].notes=[newNote(1400,61,80)];
    expect(()=>planTimeShape(selected(p),twice)).toThrow(/同通道/);
    p.tracks[2].midiChannel=8;
    expect(planTimeShape(selected(p),twice).changes.size).toBe(7);
    p.patterns[2].notes=[];p.tracks[2].midiChannel=0;
    p.patterns[2].midiEvents=[{id:'patch',tick:0,order:0,event:{type:'programChange',channel:0,deltaTime:0,programNumber:3}}];
    expect(planTimeShape(selected(p),twice).changes.size).toBe(7);
    p.patterns[2].midiEvents[0].tick=960;
    expect(()=>planTimeShape(selected(p),twice)).toThrow(/动态 MIDI/);
    p.patterns[2].midiEvents[0].event={type:'controller',channel:0,controllerType:64,value:127,deltaTime:0};
    expect(()=>planTimeShape(selected(p),twice)).toThrow(/动态 MIDI/);
  });
  it('respects mapped drum offsets, requests confirmation and checks actual duplicated hit releases',()=>{
    const p=createProject();p.tracks[0].drumPresetId='kit';
    p.patterns[0].notes=[newNote(480,69,240),newNote(1440,69,240)];
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'m',trigger:69,notes:[
      {id:'hit',instrumentId:'snare',midi:64,offsetBeats:.125,durationBeats:.75,velocity:.7}]}]}];
    expect(()=>apply(p)).toThrow(/同通道/);
    p.drumPresets[0].mappings[0].notes[0].durationBeats=.125;
    const plan=planTimeShape(one(p),twice);expect(plan.warnings.join(' ')).toMatch(/鼓组/);
    expect(renderNoteEvents(apply(p)).notes.map(n=>[n.absoluteTick,n.duration])).toEqual([[600,120],[1080,120]]);
  });
  it('rejects altered proposals, stale history, locked, looped and linked sources as a whole',()=>{
    const p=score(),plan=planTimeShape(selected(p),twice);
    expect(()=>commitTimeShape(p,{...plan,changes:new Map()},true)).toThrow(/不一致/);
    expect(()=>commitTimeShape(structuredClone(p),plan,true)).toThrow(/变化/);
    p.tracks[0].locked=true;expect(()=>one(p)).toThrow(/锁定/);p.tracks[0].locked=false;
    p.regions[0].loop=true;expect(()=>one(p)).toThrow(/循环/);p.regions[0].loop=false;
    p.regions.push({...p.regions[0],id:'alias',start:3840});expect(()=>one(p)).toThrow(/共享/);
  });
});

describe('Reflect selected positions in absolute project time',()=>{
  const starts:TimeCommand={kind:'reverse',mirror:'starts'},spans:TimeCommand={kind:'reverse',mirror:'spans'};
  const reflect=(p:Project,cmd:TimeCommand)=>produce(p,d=>{commitTimeShape(d,planTimeShape(selected(p),cmd),true);});
  it('reflects onsets with unequal durations without splitting a chord, even across cropped patterns',()=>{
    const p=score();p.patterns[0].notes[1].duration=240;
    const first=reflect(p,starts);
    expect(first.patterns[0].notes.map(n=>[n.tick,n.duration])).toEqual([[2880,480],[2880,240],[1920,480],[960,480]]);
    expect(first.patterns[1].notes.map(n=>n.tick)).toEqual([0,2520,1560,600]);
    expect(first.patterns[0].notes[2].muted).toBe(true);
    expect(first.patterns[1].notes[0]).toEqual(p.patterns[1].notes[0]);
    expect(first.tempos).toEqual(p.tempos);expect(first.regions).toEqual(p.regions);
    expect(reflect(first,starts)).toEqual(p);
  });
  it('requires confirmation before a span reflection separates or joins attacks, and remains reversible',()=>{
    const p=score();p.patterns[0].notes[1].duration=240;p.patterns[1].notes[2].duration=1440;
    const plan=planTimeShape(selected(p),spans);
    expect(plan.warnings.join(' ')).toContain('拆开 2 处同时起音，并产生 1 处新的同时起音');
    expect(()=>commitTimeShape(p,plan)).toThrow(/核对/);
    const first=reflect(p,spans);
    expect(first.patterns[0].notes.map(n=>n.tick)).toEqual([2880,3120,1920,960]);
    expect(first.patterns[1].notes.map(n=>n.tick)).toEqual([0,2520,600,600]);
    expect(reflect(first,spans)).toEqual(p);
  });
  it('checks reverse-specific tail and offset boundaries and leaves the original unmodified',()=>{
    const p=score();p.patterns[0].notes[0].duration=1080;
    const before=structuredClone(p);
    expect(()=>reflect(p,starts)).toThrow(/边界/);
    expect(p).toEqual(before);
    p.regions[1].start=1440;p.patterns[1].notes=[newNote(1560,64,480)];
    expect(()=>reflect(p,spans)).toThrow(/边界/);
    expect(()=>planTimeShape(selected(p),{kind:'reverse',mirror:'source'} as unknown as TimeCommand)).toThrow(/反转方式/);
  });
  it('rejects an unselected channel collision and ignores a one-attack group with no movement',()=>{
    const p=score();p.patterns[2].notes=[newNote(2800,60,200)];
    expect(()=>reflect(p,starts)).toThrow(/同通道/);
    const q=createProject();q.patterns[0].notes=[newNote(700,60,100),newNote(700,67,400)];
    const plan=planTimeShape(one(q),starts);
    expect(plan.changes.size).toBe(0);expect(commitTimeShape(q,plan)).toBe(false);
  });
});
