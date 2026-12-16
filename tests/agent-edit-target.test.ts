import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/project';
import { formatAgentTarget } from '../src/agent/edit-target';

describe('Agent edit location', () => {
  it('identifies one placement and its shared looping source without including project contents', () => {
    const p = createProject();
    const source = p.regions[0];
    const copy = {...source,id:'copy',start:9600,offset:480,length:7680,loop:true};
    p.regions.push(copy);
    p.patterns[0].name = 'A"\nB';
    const text = formatAgentTarget(p,{kind:'region',id:'copy'})!;
    expect(text).toContain('[9600, 17280)');
    expect(text).toContain('共 2 个片段');
    expect(text.split('\n')).toHaveLength(2);
    const target = JSON.parse(text.split('\n')[1]);
    expect(target).toMatchObject({projectId:p.id,trackId:source.trackId,regionId:'copy',patternId:source.patternId,
      patternName:p.patterns[0].name,ppq:p.ppq,offset:480,loop:true,start:9600,length:7680});
    expect(target).not.toHaveProperty('notes');
  });
  it('distinguishes duplicate names and lane tick zero from the whole track', () => {
    const p = createProject();
    p.tracks.push({...p.tracks[0],id:'second',locked:true});
    const target = {kind:'track' as const,id:'second'};
    const read = (tick?:number) => JSON.parse(formatAgentTarget(p,{...target,tick})!.split('\n')[1]);
    expect(read()).toMatchObject({trackId:'second',trackNumber:2,locked:true});
    expect(read()).not.toHaveProperty('tick');
    expect(read(0).tick).toBe(0);
  });
  it('never resolves a stale target by matching name or selection', () => {
    const p = createProject();
    for (const kind of ['track','region','audio'] as const) expect(formatAgentTarget(p,{kind,id:'missing'})).toBeUndefined();
    p.patterns = [];
    expect(formatAgentTarget(p,{kind:'region',id:p.regions[0].id})).toBeUndefined();
  });
  it('keeps audio offsets in seconds and omits assets', () => {
    const p = createProject();
    p.audioClips = [{id:'clip',name:'audio',trackId:p.tracks[0].id,assetId:'private-asset',start:120,offsetSeconds:.5,durationSeconds:2,muted:false}];
    const text = formatAgentTarget(p,{kind:'audio',id:'clip'})!;
    expect(JSON.parse(text.split('\n')[1])).toMatchObject({audioClipId:'clip',start:120,offsetSeconds:.5,durationSeconds:2});
    expect(text).not.toContain('private-asset');
  });
});
