import { describe,expect,it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { exportNbs,importNbs,inspectNbsHeader,type NbsImportGrid } from '../src/core/nbs';
import { createProject,flattenNotes,newNote,validateProject } from '../src/core/project';
import { openNbsx,saveNbsx } from '../src/core/container';
import { tickToSeconds } from '../src/core/time';
import { createMeterMap } from '../src/core/meter';

function song() {
  const p=createProject('grid fixture'),q=p.ppq;
  p.patterns[0].length=p.regions[0].length=10*q;
  p.patterns[0].notes=[0,q/4,q,q*2,q*4,q*5,q*8].map((t,i)=>newNote(t,62+i,120));
  return p;
}
function wire(bytes:Uint8Array) {
  const data=fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const notes=data.layers.all.flatMap(l=>l.notes.getTicks.map(t=>({tick:t,...l.notes.all[t]})));
  return {tps:data.getTempo(),music:notes.filter(n=>n.instrument===0).map(n=>n.tick),
    changes:notes.filter(n=>n.instrument!==0).map(n=>[n.tick,n.pitch])};
}
const fixtures=([4,5,6] as const).flatMap(version=>([8,12] as const).map(grid=>({version,grid,preset:grid===8?'bpm-7.5' as const:'bpm-5' as const})));
describe('explicit original-grid import; legacy Ctrl+O remains unchanged',()=>{
  it.each(fixtures)('restores original bar markers and BPM for grid $grid v$version; identical absolute onsets',({version,grid,preset})=>{
    const p=song(),q=p.ppq;
    p.tempos.push({tick:2*q,bpm:150},{tick:5*q,bpm:90});
    const bytes=exportNbs(p,version,preset).bytes,copy=bytes.slice();
    const original=wire(bytes);
    expect(original).toEqual({tps:2*grid,music:[0,grid/4,grid,2*grid,4*grid,5*grid,8*grid],
      changes:[[0,30*grid],[2*grid,150*grid/4],[5*grid,90*grid/4]]});
    expect(inspectNbsHeader(bytes)).toEqual({version,layerCount:2,ticksPerSecond:2*grid});
    const legacy=importNbs(bytes,'old.nbs').project;
    const {project:actual,diagnostics}=importNbs(bytes,'grid.nbs',{grid});
    validateProject(actual);validateProject(legacy);
    const reopened=openNbsx(saveNbsx(actual));expect(reopened.tempos).toEqual(p.tempos);
    expect(reopened.provenance?.metadata.importGrid).toBe(grid);
    expect(diagnostics.some(d=>d.code==='nbs-import-grid')).toBe(true);
    expect(legacy.provenance?.metadata.importGrid).toBeUndefined();
    expect(legacy.tempos).toEqual(p.tempos.map(t=>({tick:t.tick*grid/4,bpm:t.bpm*grid/4})));
    const target=flattenNotes(p),after=flattenNotes(reopened),before=flattenNotes(legacy);
    expect(after.map(n=>n.absoluteTick)).toEqual(target.map(n=>n.absoluteTick));
    expect(after.map(n=>n.duration)).toEqual(target.map(()=>q/grid));
    expect(createMeterMap(reopened).at(after[4].absoluteTick).bar).toBe(2);
    expect(createMeterMap(legacy).at(before[4].absoluteTick).bar).toBe(1+grid/4);
    for(let i=0;i<target.length;i++){
      const t=tickToSeconds(after[i].absoluteTick,reopened);
      expect(t).toBeCloseTo(tickToSeconds(before[i].absoluteTick,legacy),11);
      expect(t).toBeCloseTo(tickToSeconds(target[i].absoluteTick,p),11);
    }
    expect(wire(exportNbs(reopened,version,preset).bytes)).toEqual(original);
    expect(bytes).toEqual(copy);
  });
  it.each(fixtures)('reads decimal header TPS as stored for grid $grid v$version; no invented precision',({version,grid,preset})=>{
    const p=song();p.tempos[0].bpm=137;
    const bytes=exportNbs(p,version,preset).bytes;
    const a=importNbs(bytes,'x.nbs',{grid}).project,b=importNbs(bytes,'x.nbs').project;
    const rate=grid===8?18.27:27.4;
    expect(a.tempos[0].bpm).toBeCloseTo(grid===8?137.025:137,10);
    expect(b.tempos[0].bpm).toBeCloseTo(rate*15,10);
    for (const n of flattenNotes(a))
      expect(tickToSeconds(n.absoluteTick,a)).toBeCloseTo(n.absoluteTick*grid/a.ppq/rate,10);
    expect(wire(exportNbs(a,version,preset).bytes)).toEqual(wire(bytes));
  });
  it('preserves a 361/3 BPM functional event without relaxing strict floor on edited, shifted or unrelated data',()=>{
    const p=song(),q=p.ppq;
    p.tempos.push({tick:2*q,bpm:120.4});
    const bytes=exportNbs(p,5,'bpm-5').bytes;
    expect(wire(bytes).changes).toEqual([[0,360],[24,361]]);
    const a=openNbsx(saveNbsx(importNbs(bytes,'x.nbs',{grid:12}).project));
    expect(a.tempos[1]).toEqual({tick:2*q,bpm:361/3});
    const exact=exportNbs(a,5,'bpm-5');
    expect(wire(exact.bytes)).toEqual(wire(bytes));
    expect(exact.diagnostics.some(d=>d.code==='nbs-tempo-changer-precision')).toBe(false);
    const lower=structuredClone(a);lower.tempos[1].bpm-=1e-10;
    expect(wire(exportNbs(lower,5,'bpm-5').bytes).changes).toEqual([[0,360],[24,360]]);
    const shifted=structuredClone(a);shifted.tempos[1].tick++;
    expect(wire(exportNbs(shifted,5,'bpm-5').bytes).changes).toEqual([[0,360],[24,360]]);
    const unrelated=structuredClone(a);delete unrelated.provenance;
    expect(wire(exportNbs(unrelated,5,'bpm-5').bytes).changes).toEqual([[0,360],[24,360]]);
    const bad=structuredClone(a);bad.provenance!.metadata.functionalEvents=[null,'bad',{tick:24,detune:361.5}];
    expect(wire(exportNbs(bad,5,'bpm-5').bytes).changes).toEqual([[0,360],[24,360]]);
  });
  it('does not silently infer the grid from note density, header speed or file name',()=>{
    const p=song(),bytes=exportNbs(p,5,'bpm-7.5').bytes;
    for (const grid of [undefined,4] as const){
      const x=importNbs(bytes,'原网格12格.nbs',{grid}).project;
      expect(x.tempos[0].bpm).toBe(240);
      expect(x.patterns[0].notes[4].tick).toBe(8*p.ppq);
    }
    for(const grid of [0,3,5,16,NaN,Infinity,'8',null]) {
      expect(()=>importNbs(bytes,'bad.nbs',{grid:grid as NbsImportGrid})).toThrow(/4、8 或 12/);
    }
    expect(()=>inspectNbsHeader(bytes.slice(0,5))).toThrow(/结束/);
    expect(()=>importNbs(bytes.slice(0,5),'bad.nbs',{grid:12})).toThrow(/结束/);
  });
});
