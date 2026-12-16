import { describe, expect, it } from 'vitest';
import { createProject, newNote, newTrack } from '../src/core/project';
import { selectionLocators, type LocatorFit, type LocatorSelection } from '../src/core/selection-locators';
import { commandForShortcut, inspectShortcuts, parseShortcutConfig } from '../src/core/shortcuts';
import { focusRollSource, projectMultiRoll } from '../src/core/multi-roll';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx,saveNbsx } from '../src/core/container';
import type { Project } from '../src/core/types';

const visible=(p:Project)=>new Set(p.tracks.map(t=>t.id));
function clips(p:Project,fit:LocatorFit='exact',ids=p.regions.map(r=>r.id),audio:string[]=[]) {
  return selectionLocators(p,{kind:'clips',regions:new Set(ids),audio:new Set(audio)},fit,visible(p));
}
function notes(p:Project,fit:LocatorFit='exact',ids=p.patterns[0].notes.map(n=>n.id)) {
  return selectionLocators(p,{kind:'notes',primaryId:p.regions[0].id,ids:new Set(ids)},fit,visible(p));
}
function two() {
  const p=createProject(), t=newTrack('B',1);
  p.tracks.push(t);
  p.regions.push({id:'r2',patternId:'p2',trackId:t.id,offset:480,start:3840,length:960,loop:false});
  p.patterns.push({id:'p2',name:'B',length:1920,notes:[newNote(600,62,1440)]});
  p.patterns[0].notes=[newNote(480,60,480)];
  return p;
}
const projection=(p:Project)=>projectMultiRoll(p,new Set(p.regions.map(r=>r.id)),p.regions[0].id,visible(p))!;
const projected=(p:Project, roll=projection(p), fit:LocatorFit='exact', ids=[...roll.byId.keys()])=>
  selectionLocators(p,{kind:'notes',primaryId:roll.primary.region.id,ids:new Set(ids),roll},fit,visible(p));

describe('selection locators',()=>{
  it('distinguishes clips from selected notes, including tails past a cropped clip and holes',()=>{
    const p=two(), before=structuredClone(p);
    expect(clips(p)).toEqual({start:0,end:4800});
    expect(projected(p)).toEqual({start:480,end:5400});
    expect(projected(p,focusRollSource(projection(p)))).toEqual({start:480,end:960});
    expect(p).toEqual(before);
  });
  it('counts events beginning at a barline, not a release on the same tick',()=>{
    const p=createProject();
    p.regions[0].length=p.patterns[0].length=7680;
    p.patterns[0].notes=[newNote(120,60,3720)];
    expect(notes(p,'bars')).toEqual({start:0,end:3840});
    p.patterns[0].notes.push(newNote(3840,62,0));
    expect(notes(p)).toEqual({start:120,end:3841});
    expect(notes(p,'bars')).toEqual({start:0,end:7680});
    expect(notes(p,'bars',[p.patterns[0].notes[1].id])).toEqual({start:3840,end:7680});
  });
  it('uses actual bars across a partial 4/4, then 5/8 and a tempo change',()=>{
    const p=createProject();
    p.tempos.push({tick:1600,bpm:150});
    p.timeSignatures.push({tick:1440,numerator:5,denominator:8});
    p.patterns[0].notes=[newNote(0,60,1440),newNote(2000,62,1840)];
    const [a,b]=p.patterns[0].notes;
    expect(notes(p,'bars',[a.id])).toEqual({start:0,end:1440});
    expect(notes(p,'bars',[b.id])).toEqual({start:1440,end:3840});
    expect(notes(p,'bars')).toEqual({start:0,end:3840});
    b.duration++;
    expect(notes(p,'bars')).toEqual({start:0,end:6240});
  });
  it('keeps track and grouping data, previous disabled range, undo, redo and NBSX',()=>{
    const p=two();
    p.cycle={start:20,end:550,enabled:false};
    p.arrangementTrackGroups=[{id:'g',name:'A',trackIds:p.tracks.map(t=>t.id),collapsed:false}];
    const session=new ProjectSession(p), before=structuredClone(p), locators=projected(p);
    session.batch([{cmd:'cycle.set',args:{...locators,enabled:true}}],{origin:'user',label:'设置循环'});
    const expected={...before,modifiedAt:session.project.modifiedAt,cycle:{...locators,enabled:true}};
    expect(session.project).toStrictEqual(expected);
    expect(openNbsx(saveNbsx(session.project)).cycle).toEqual(expected.cycle);
    session.undo();expect(session.project).toStrictEqual(before);
    session.redo();expect(session.project).toStrictEqual(expected);
  });
  it('uses the selected loop occurrence, not the first one or a raw ambiguous source',()=>{
    const p=two(),r=p.regions[0];
    Object.assign(r,{loop:true,offset:1440,length:9000,start:1000});
    expect(()=>notes(p)).toThrow(/多次/);
    const roll=projection(p);
    const pair=[...roll.byId].filter(([,hit])=>hit.source.region===r);
    expect(pair.map(([,hit])=>hit.cycle)).toEqual([1,2]);
    expect(projected(p,roll,'exact',[pair[1][0]])).toEqual({start:7720,end:8200});
    r.length=3300;
    expect(notes(p)).toEqual({start:3880,end:4360});
    expect(()=>projected(p,roll,'exact',[pair[1][0]])).toThrow(/播放范围/);
  });
  it('maps shared source notes only to the chosen arrangement clip without unlinking',()=>{
    const p=two();p.regions[1].patternId=p.patterns[0].id;
    p.tracks[1].locked=true;
    const roll=projection(p), before=structuredClone(p);
    const ids=[...roll.byId].filter(([,hit])=>hit.source.region.id==='r2').map(([id])=>id);
    expect(projected(p,roll,'exact',ids)).toEqual({start:3840,end:4320});
    expect(p).toEqual(before);
  });
  it('never falls back to clips, another pattern, or a partial selection on missing input',()=>{
    const p=two(),roll=projection(p);
    expect(()=>notes(p,'exact',[])).toThrow(/卷帘/);
    expect(()=>clips(p,'exact',[])).toThrow(/编曲区/);
    expect(()=>notes(p,'exact',['missing',p.patterns[0].notes[0].id])).toThrow(/变化/);
    expect(()=>clips(p,'exact',['r2','absent'])).toThrow(/变化/);
    expect(()=>projected(p,roll,'exact',['unknown'])).toThrow(/来源/);
    expect(()=>projected(structuredClone(p),roll)).toThrow(/变化/);
    p.regions[0].offset=960;
    expect(()=>notes(p)).toThrow(/裁掉/);
  });
  it('rejects a mixed hidden and visible selection without writing an incomplete cycle',()=>{
    const p=two(),roll=projection(p);
    const points:LocatorSelection[]=[
      {kind:'clips',audio:new Set(),regions:new Set(p.regions.map(r=>r.id))},
      {kind:'notes',ids:new Set(roll.byId.keys()),roll,primaryId:p.regions[0].id},
    ];
    for (const target of points)
      expect(()=>selectionLocators(p,target,'exact',new Set([p.tracks[0].id]))).toThrow(/隐藏/);
    expect(p.cycle).toBeUndefined();
  });
  it('requires the real 50ms safety floor; never stretches short notes into a different rhythm',()=>{
    const p=createProject();p.patterns[0].notes=[newNote(0,60,95)];
    expect(()=>notes(p)).toThrow(/50 毫秒/);
    expect(notes(p,'bars')).toEqual({start:0,end:3840});
    p.patterns[0].notes[0].duration=96;
    expect(notes(p)).toEqual({start:0,end:96});
    p.tempos.push({tick:48,bpm:240});
    expect(()=>notes(p)).toThrow(/50 毫秒/);
    p.patterns[0].notes[0].duration=144;
    expect(notes(p)).toEqual({start:0,end:144});
  });
  it('rejects a tail or complete bar beyond the maximum tick rather than truncating',()=>{
    const p=createProject();Object.assign(p.regions[0],{start:1e12-1000,length:1000});
    p.patterns[0].notes=[newNote(480,62,600)];
    expect(()=>notes(p)).toThrow(/工程范围/);
    p.patterns[0].notes[0].duration=520;
    expect(notes(p)).toEqual({start:1e12-520,end:1e12});
    expect(()=>notes(p,'bars')).toThrow(/工程范围/);
  });
  it('takes audio file duration, not file offset, across the tempo boundary',()=>{
    const p=createProject(),a=newTrack('Audio',1);a.kind='audio';p.tracks.push(a);
    p.tempos.push({tick:960,bpm:60});
    p.audioClips=[{id:'a',trackId:a.id,assetId:'asset',name:'A',start:480,offsetSeconds:37,durationSeconds:.75}];
    expect(clips(p,'exact',[],['a'])).toEqual({start:480,end:1440});
    expect(clips(p,'exact',[p.regions[0].id],['a'])).toEqual({start:0,end:3840});
    expect(clips(p,'bars',[],['a'])).toEqual({start:0,end:3840});
    expect(()=>clips(p,'exact',[],['a','other'])).toThrow(/变化/);
  });
  it('streams a large range without spreading the selection as function arguments',()=>{
    const p=createProject(), n=160000, seed=newNote(0,62,2);
    p.patterns[0].notes=Array.from({length:n},(_,i)=>({...seed,id:String(i),tick:i}));
    p.regions[0].length=p.patterns[0].length=n;
    expect(notes(p)).toEqual({start:0,end:n+1});
  });
  it('uses Cmd/Ctrl+U only for Logic and never takes over an old custom binding',()=>{
    for(const os of ['Win32','MacIntel']) {
      for (const preset of ['logic','fl','nbs'] as const) {
        const checked=inspectShortcuts(preset,{},os);
        expect(checked.valid).toBe(true);
        expect(commandForShortcut('Ctrl+U',checked.effective,os)).toBe(preset==='logic'?'cycle-selection':undefined);
      }
      const custom={draw:'Ctrl+U','cycle-selection-bars':'Ctrl+Shift+U'};
      const stored=parseShortcutConfig(JSON.stringify({preset:'logic',shortcuts:custom}),os).config;
      expect(stored.shortcuts).toEqual(custom);
      const checked=inspectShortcuts('logic',stored.shortcuts,os);
      expect(checked.valid).toBe(true);
      expect(commandForShortcut('Ctrl+U',checked.effective,os)).toBe('draw');
      expect(commandForShortcut('Ctrl+Shift+U',checked.effective,os)).toBe('cycle-selection-bars');
    }
  });
});
