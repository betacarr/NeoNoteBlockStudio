import { describe,expect,it } from 'vitest';
import { createProject,newNote } from '../src/core/project';
import { commitRegionTranspose,leastOutsideShifts,openTransposeSource,planRegionTranspose } from '../src/core/region-transpose';
import type { Project } from '../src/core/types';

function score(keys:number[]) {
  const p=createProject();
  p.regions[0].length=p.patterns[0].length=keys.length*120;
  p.patterns[0].notes=keys.map((key,i)=>({...newNote(i*120,key,60),id:'key-'+i}));
  return p;
}
const open=(p:Project)=>openTransposeSource(p,new Set([p.regions[0].id]));
const best=(keys:number[])=>leastOutsideShifts(open(score(keys)));
describe('least outside: one integer shift, never individual octave folding',()=>{
  it('offers the closest lower and higher equally optimal alternatives when neither fits all',()=>{
    expect(best([53,79,66])).toEqual({outside:1,nearest:[-1,1]});
    expect(best([53,82,66])).toEqual({outside:1,nearest:[1,-4]});
    expect(best([53,82,82,66])).toEqual({outside:1,nearest:[-4]});
    expect(best([53,53,82,66])).toEqual({outside:1,nearest:[1]});
  });
  it('favors the original key when no global shift improves coverage; avoids false promises',()=>{
    expect(best([54,79,66])).toEqual({outside:1,nearest:[0]});
    expect(best([54,78])).toEqual({outside:0,nearest:[0]});
    expect(best([78,79])).toEqual({outside:0,nearest:[-1]});
    expect(best([53,54])).toEqual({outside:0,nearest:[1]});
    expect(best([0,127])).toBeUndefined();
    expect(best([20,108])).toBeUndefined();
    expect(best([20,107])).toEqual({outside:2,nearest:[1]});
    expect(best([22,109])).toEqual({outside:2,nearest:[-1]});
  });
  it('includes fractional detune, per-note overrides, extreme shifts; ignores drum and silent keys',()=>{
    const p=score([53,78,78,74,1,127]);
    const notes=p.patterns[0].notes;
    notes[1].detune=.25;
    notes[2].instrumentId='bass';
    p.instruments.find(i=>i.id==='bass')!.rootMidi=65;
    notes[4].velocity=0;
    notes[5].instrumentId='hat';
    const s=open(p);
    expect([s.drums,s.silent,s.clips]).toEqual([1,1,1]);
    expect(leastOutsideShifts(s)).toEqual({outside:1,nearest:[-1]});
    notes[1].detune=32767;notes[2].detune=-32768;
    expect(leastOutsideShifts(open(p))).toEqual({outside:2,nearest:[1]});
  });
  it('does not reward a musically higher coverage that would clip NBS keys',()=>{
    const p=score([21,80,80,80,80]);const s=open(p);
    expect(leastOutsideShifts(s)).toEqual({outside:5,nearest:[0]});
    expect(()=>planRegionTranspose(s,-2)).toThrow(/NBS/);
  });
  it('does not commit, auto-acknowledge, or bypass output checks',()=>{
    const p=score([53,79,79,78]);
    p.patterns[0].notes[3].tick=p.patterns[0].notes[2].tick;
    const original=structuredClone(p),r=p.regions[0];
    const s=openTransposeSource(p,new Set([r.id]),'',{primaryId:r.id,ids:new Set(['key-0','key-1','key-2'])});
    expect(leastOutsideShifts(s)).toEqual({outside:1,nearest:[-1]});
    const plan=planRegionTranspose(s,-1);
    expect(()=>commitRegionTranspose(p,plan)).toThrow(/核对/);
    expect(()=>commitRegionTranspose(p,plan,true)).toThrow(/同通道/);
    expect(p).toEqual(original);
  });
  it('matches an independent brute-force scan over 500 deterministic mixed instruments and interval widths',()=>{
    let seed=90717;
    const random=(limit:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%limit;};
    for (let i=0;i<500;i++) {
      const first=random(95),width=1+random(127-first);
      const p=score(Array.from({length:1+random(45)},()=>first+random(width)));
      const notes=p.patterns[0].notes;
      for (const id of ['harp','bass','bell']) p.instruments.find(m=>m.id===id)!.rootMidi=random(500)/4;
      for (const n of notes) {
        n.instrumentId=['harp','bass','bell'][random(3)];
        n.detune=(random(13)-6)*25;
      }
      const s=open(p);
      const valid=[];
      for (let shift=-127;shift<=127;shift++) {
        if (notes.some(n=>n.midi+shift<21 || n.midi+shift>108)) continue;
        let outside=0;
        for (const n of notes) {
          const root=p.instruments.find(m=>m.id===n.instrumentId)!.rootMidi;
          if (Math.abs(n.midi+shift+n.detune/100-root)>12) outside++;
        }
        valid.push({shift,outside});
      }
      const suggestion=leastOutsideShifts(s);
      if (!valid.length) {expect(suggestion).toBeUndefined();continue;}
      const min=Math.min(...valid.map(v=>v.outside));
      const candidates=valid.filter(v=>v.outside===min).map(v=>v.shift).sort((a,b)=>Math.abs(a)-Math.abs(b)||a-b);
      const expectSteps=candidates[0]===0?[0]:candidates.filter((n,j)=>candidates.findIndex(step=>Math.sign(step)===Math.sign(n))===j);
      expect(suggestion).toEqual({outside:min,nearest:expectSteps});
      for(const step of expectSteps) expect(planRegionTranspose(s,step).outside).toBe(min);
    }
  });
  it('keeps doubled / unison notes as distinct events across 20,000 attacks',()=>{
    const s=open(score(Array.from({length:20000},(_,i)=>i<9800?53:79)));
    expect(leastOutsideShifts(s)).toEqual({outside:9800,nearest:[-1]});
    expect(planRegionTranspose(s,0).outside).toBe(20000);
  });
});
