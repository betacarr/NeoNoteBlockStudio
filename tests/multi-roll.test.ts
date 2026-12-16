import { describe, it, expect } from 'vitest';
import { produce } from 'immer';
import { projectMultiRoll, commitMultiRoll, focusRollSource } from '../src/core/multi-roll';
import { createProject, newNote, newTrack } from '../src/core/project';
import { openNbsx, saveNbsx } from '../src/core/container';
import type { Project } from '../src/core/types';

function fixture() {
  const p = createProject();
  p.tracks = [newTrack('Bass'),newTrack('Lead',1),newTrack('Other',2)];
  p.patterns = [
    { id:'a',name:'A',length:3840,notes:[newNote(480,60)] },
    { id:'b',name:'B',length:3840,notes:[newNote(240,55),newNote(1920,67),newNote(3600,78)] }
  ];
  p.regions = [
    { id:'a1',patternId:'a',trackId:p.tracks[0].id,start:0,length:3840,offset:0,loop:false },
    { id:'b1',patternId:'b',trackId:p.tracks[1].id,start:1920,length:2400,offset:960,loop:false },
    { id:'a2',patternId:'a',trackId:p.tracks[2].id,start:5760,length:3840,offset:0,loop:false }
  ];
  return p;
}
const roll = (p: Project, ids = ['a1','b1']) => projectMultiRoll(p,new Set(ids),ids[ids.length-1])!;
describe('Multi-region piano source routing',()=>{
  it('shows only selected attacks within each crop; uses project time and the right track colors',()=>{
    const p=fixture(), r=roll(p);
    expect(r.pattern.notes.map(n=>n.tick)).toEqual([480,2880]);
    expect(r.byId.get(r.pattern.notes[1].id)?.source.track.id).toBe(p.tracks[1].id);
    expect(projectMultiRoll(p,new Set(['a1']),'a1')).toBeUndefined();
    const updated=produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.map(n=>({...n,tick:n.tick+60,midi:n.midi+1})));});
    expect(updated.patterns.map(pt=>pt.notes.map(n=>[n.tick,n.midi]))).toEqual([[[540,61]],[[240,55],[1980,68],[3600,78]]]);
    expect(updated.patterns[1].notes[0]).toBe(p.patterns[1].notes[0]);
    expect(updated.regions).toBe(p.regions);
  });
  it('writes additions only to primary, with original ids on disk; rejects outside starts',()=>{
    const p=fixture(), r=roll(p), n=newNote(2400,69);
    const next=produce(p,draft=>{commitMultiRoll(draft,r,[...r.pattern.notes,n]);});
    const disk=openNbsx(saveNbsx(next));
    expect(disk.patterns[0].notes).toEqual(p.patterns[0].notes);
    expect(disk.patterns[1].notes.at(-1)).toEqual({...n,tick:1440});
    expect(()=>produce(p,draft=>{commitMultiRoll(draft,r,[...r.pattern.notes,newNote(1,42)]);})).toThrow(/主片段/);
  });
  it('collapses linked instances, including loop offsets, to one source mutation',()=>{
    const p=fixture();Object.assign(p.regions[0],{offset:960,length:8000,loop:true});
    const r=roll(p,['a1','a2']);
    expect(r.pattern.notes.map(n=>n.tick)).toEqual([3360,7200,6240]);
    const next=produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.map(n=>({...n,midi:n.midi+1})));});
    expect(next.patterns[0].notes.map(n=>n.midi)).toEqual([61]);
    expect(roll(next,['a1','a2']).pattern.notes.map(n=>n.midi)).toEqual([61,61,61]);
    const deleted=produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.slice(1));});
    expect(deleted.patterns[0].notes).toEqual([]);
    expect(()=>produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.map((n,i)=>({...n,midi:n.midi+i+1})));})).toThrow(/冲突/);
  });
  it('blocks locked tracks even through unselected linked instances and keeps the gesture atomic',()=>{
    const p=fixture();p.tracks[2].locked=true;
    const r=roll(p);
    expect(r.sources[0].locked).toBe(true);
    expect(()=>produce(p,draft=>{commitMultiRoll(draft,r,[]);})).toThrow(/锁定/);
    expect(p.patterns[0].notes[0].midi).toBe(60);
    const next=produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.filter(n=>n.midi!==67));});
    expect(next.patterns[1].notes).toHaveLength(2);
    expect(next.patterns[0]).toBe(p.patterns[0]);
  });
  it('does not publish an earlier change on failure even outside Immer',()=>{
    const p=fixture(), r=roll(p), before=structuredClone(p);
    expect(()=>commitMultiRoll(p,r,r.pattern.notes.map((n,i)=>({...n,midi:i?888:66})))).toThrow();
    expect(p).toEqual(before);
    // Guard against a stale projection whose unselected alias has since been locked.
    p.tracks[2].locked=true;
    expect(()=>commitMultiRoll(p,r,r.pattern.notes.map(n=>({...n,midi:n.midi+1})))).toThrow(/锁定/);
    expect(p.patterns).toEqual(before.patterns);
  });
  it('aborts an invalid second edit without publishing the first',()=>{
    const p=fixture(), r=roll(p);
    expect(()=>produce(p,draft=>{commitMultiRoll(draft,r,r.pattern.notes.map((n,i)=>({...n,midi:i?888:66})));})).toThrow();
    expect(p.patterns[0].notes[0].midi).toBe(60);
  });
});

describe('Temporary source focus in a multi-region roll', () => {
  it('keeps project ticks, occurrence identities, cropped tails and the overview camera', () => {
    const p=fixture(), full=roll(p), focused=focusRollSource(full);
    expect(focused.sources).toEqual([full.primary]);
    expect(focused.pattern.id).toBe(full.pattern.id);
    expect(focused.pattern.length).toBe(full.pattern.length);
    expect(focused.pattern.notes).toEqual([full.pattern.notes[1]]);
    expect(focused.pattern.notes[0].tick).toBe(2880);
    expect([...focused.byId.keys()]).toEqual([full.pattern.notes[1].id]);
    const changed=produce(p,draft=>{commitMultiRoll(draft,focused,focused.pattern.notes.map(n=>({...n,midi:n.midi+1})));});
    expect(changed.patterns[0]).toBe(p.patterns[0]);
    expect(changed.patterns[1].notes.map(n=>[n.tick,n.midi])).toEqual([[240,55],[1920,68],[3600,78]]);
    expect(full.pattern.notes.map(n=>n.midi)).toEqual([60,67]);
    const removed=produce(p,draft=>{commitMultiRoll(draft,focused,[]);});
    expect(removed.patterns[1].notes.map(n=>n.midi)).toEqual([55,78]);
    expect(removed.patterns[0]).toBe(p.patterns[0]);
  });
  it('inserts only inside the active clip and never at the next region boundary', () => {
    const p=fixture(), focused=focusRollSource(roll(p));
    const insert=(tick:number)=>produce(p,draft=>{
      commitMultiRoll(draft,focused,[...focused.pattern.notes,newNote(tick,70)]);
    });
    expect(()=>insert(1919)).toThrow(/范围/);
    expect(()=>insert(4320)).toThrow(/范围/);
    const result=insert(2400);
    expect(result.patterns[0]).toBe(p.patterns[0]);
    expect(result.patterns[1].notes.find(n=>n.midi===70)?.tick).toBe(1440);
  });
  it.each(['loop','alias','lock'] as const)('makes %s preview-only without locking the actual track', kind => {
    const p=fixture();
    if (kind==='loop') { p.regions[1].loop=true; p.regions[1].length=7680; }
    if (kind==='lock') p.tracks[1].locked=true;
    const full=roll(p,kind==='alias'?['b1','a1']:['a1','b1']);
    const before=structuredClone(p), focused=focusRollSource(full);
    expect(focused.primary.locked).toBe(true);
    expect(focused.pattern.notes.length).toBeGreaterThan(0);
    expect([...focused.byId.values()].every(hit=>hit.source.locked)).toBe(true);
    expect(()=>commitMultiRoll(p,focused,[])).toThrow(/锁定/);
    expect(()=>commitMultiRoll(p,focused,[...focused.pattern.notes,newNote(focused.primary.region.start,62)])).toThrow(/锁定/);
    expect(p).toEqual(before);
    expect(full.primary.locked).toBe(kind==='lock');
  });
  it('does not work around the expansion cap', () => {
    expect(()=>focusRollSource({...roll(fixture()),problem:'展开超限'})).toThrow(/展开超限/);
  });
});
