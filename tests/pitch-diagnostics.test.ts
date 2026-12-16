import { describe,expect,it } from 'vitest';
import { createProject,newNote,projectDiagnostics,renderNoteEvents,validateProject } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { query } from '../src/core/query/snapshot';
import { exportNbs } from '../src/core/nbs';
import { openNbsx,saveNbsx } from '../src/core/container';
import { createDefaultDelay } from '../src/core/delay';
import { noteScopeSource,planNoteSelection } from '../src/core/note-filter';
import { openTransposeSource,planRegionTranspose } from '../src/core/region-transpose';
import type { Diagnostic,Project } from '../src/core/types';

function score(root:number,keys:number[]) {
  const p=createProject();
  p.instruments.find(i=>i.id==='harp')!.rootMidi=root;
  p.patterns[0].notes=keys.map((key,i)=>newNote(240*i,key,120));
  return p;
}
const count=(list:Diagnostic[],code:string)=>Number(list.find(d=>d.code===code)?.message.match(/^\d+/)?.[0] ?? 0);
function assertCounts(p:Project,mc:number,nbs:number) {
  validateProject(p);const frozen=structuredClone(p);
  const items=projectDiagnostics(p);
  expect(count(items,'pitch-range')).toBe(mc);
  expect(count(items,'nbs-key-range')).toBe(nbs);
  for (const v of [4,5,6] as const) expect(count(exportNbs(p,v).diagnostics,'nbs-key-range')).toBe(nbs);
  expect(projectDiagnostics(openNbsx(saveNbsx(p)))).toEqual(items);
  expect(p).toStrictEqual(frozen);
}
describe('project hints match the sounding instrument, not a fixed harp root',()=>{
  it('avoids a false pitch warning for a valid low-root track',()=>{
    const p=score(42,[30,42,54]);
    assertCounts(p,0,0);
  });
  it('finds out-of-range pitch even if all raw keys happen to be between 54 and 78',()=>{
    const p=score(42,[54,55,66,78]);
    assertCounts(p,3,0);
  });
  it('respects per-note instruments, detune and exact endpoints; ties back to selection, transpose and analysis',()=>{
    const p=score(42,[30,54,55,78,78,90]);
    p.instruments.find(i=>i.id==='bell')!.rootMidi=90;
    const notes=p.patterns[0].notes;
    for(const i of [3,4,5]) notes[i].instrumentId='bell';
    notes[2].detune=-100;notes[3].detune=-.125;
    const s=openTransposeSource(p,new Set([p.regions[0].id]));
    const v=noteScopeSource(p,p.regions[0].id,new Set(),new Set([p.tracks[0].id]));
    const q=query(new ProjectSession(p),'analysis.report');
    expect(q).toMatchObject({outside:1});
    expect([...planNoteSelection(v,{scope:'roll',mode:'replace',rule:{kind:'block-range',issue:'outside'}}).next]).toEqual([notes[3].id]);
    expect(planRegionTranspose(s,0).outside).toBe(1);
    assertCounts(p,1,0);
  });
  it('keeps file key clipping independent of the selected instrument range or detune',()=>{
    const p=score(20,[20,21,108,109]);
    p.instruments.find(i=>i.id==='bell')!.rootMidi=109;
    for (const i of [2,3]) p.patterns[0].notes[i].instrumentId='bell';
    p.patterns[0].notes[0].detune=100;
    p.patterns[0].notes[3].detune=-100;
    assertCounts(p,0,2);
  });
  it('counts the emitted notes after loops and drum mappings, not the original trigger or a hidden octave',()=>{
    const p=score(42,[36]);p.patterns[0].length=960;p.regions[0].length=1920;p.regions[0].loop=true;
    p.tracks[0].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'map36',trigger:36,notes:[
      {id:'a',instrumentId:'harp',midi:42,offsetBeats:0,durationBeats:.25,velocity:1},
      {id:'b',instrumentId:'harp',midi:54,offsetBeats:0,durationBeats:.25,velocity:1},
    ]}]}];
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',interval:.5,tail:.5,feedback:1,wet:1};
    expect(renderNoteEvents(p).notes).toHaveLength(8);
    assertCounts(p,0,0);
    p.drumPresets[0].mappings[0].notes[1].midi=66;
    assertCounts(p,4,0);
    p.tracks[0].muted=true;
    expect(projectDiagnostics(p)).not.toContainEqual(expect.objectContaining({code:'pitch-range'}));
  });
  it('does not diagnose ordinary dry keys as emitted pitches when mapping itself failed',()=>{
    const p=score(66,[20]);
    p.tracks[0].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[]}];
    const issues=projectDiagnostics(p);
    expect(issues.some(d=>d.severity==='error' && d.message.includes('映射'))).toBe(true);
    expect(issues.some(d=>d.code==='pitch-range' || d.code==='nbs-key-range')).toBe(false);
  });
  it('checks emitted echoes for both raw key and pitch, excluding cropped and muted notes',()=>{
    const p=score(66,[1,20,66,127]);p.regions[0].offset=240;p.regions[0].length=480;
    p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',interval:.5,tail:1,feedback:1,wet:1};
    expect(renderNoteEvents(p).notes.map(n=>n.midi).sort((a,b)=>a-b)).toEqual([20,20,20,66,66,66]);
    assertCounts(p,3,3);
    p.tracks[0].muted=true;
    expect(projectDiagnostics(p)).toEqual([]);
  });
});
