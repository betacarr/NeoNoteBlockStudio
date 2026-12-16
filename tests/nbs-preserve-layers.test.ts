import { describe, expect, it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { importNbs, exportNbs, type NbsImportOptions } from '../src/core/nbs';
import { flattenNotes, validateProject } from '../src/core/project';
import { openNbsx, saveNbsx } from '../src/core/container';
import { nbsFixture } from './fixtures/nbs-interop';

const layers=[
  {name:'Dry',volume:100,pan:100}, {name:'Echo L',volume:72,pan:10},
  {name:'Echo R',volume:48,pan:190},{name:'Echo L',volume:24,pan:10},
];
const notes=layers.map((l,layer)=>({layer,tick:layer*2,instrument:0,key:45,velocity:100,pan:l.pan}));
const options={grid:8,preserveLayers:true} as const;
const attacks=(p:ReturnType<typeof importNbs>['project'],includeMuted=false)=>flattenNotes(p,includeMuted)
  .map(n=>[n.absoluteTick,n.midi,n.duration,n.gain,n.effectivePan,n.effectiveInstrument,n.detune]);

describe('per-import NBS physical layers',()=>{
  it.each([4,5,6] as const)('v%s: separates one dry voice and three same-instrument echoes, including repeated labels',version=>{
    const bytes=nbsFixture({version,tempo:16,notes,layers});
    const original=bytes.slice();
    const merged=importNbs(bytes,'dry-wet.nbs',{grid:8});
    expect(merged.project.tracks).toHaveLength(1);
    const {project:p,diagnostics}=importNbs(bytes,'dry-wet.nbs',options);
    validateProject(p);
    expect(p.tracks.map(t=>[t.name,t.volume,t.pan])).toEqual(layers.map(l=>[l.name,l.volume/100,(l.pan-100)/100]));
    expect(p.patterns).toHaveLength(4);expect(p.regions).toHaveLength(4);
    expect(attacks(p)).toEqual(attacks(merged.project));
    expect(attacks(p)).toEqual(layers.map((l,i)=>[240*i,66,120,l.volume/100,(l.pan-100)/100,'harp',0]));
    expect(diagnostics.map(d=>d.code)).toContain('nbs-preserve-layers');
    expect(diagnostics.map(d=>d.code)).not.toContain('nbs-layer-merge');
    expect(p.provenance!.metadata.preserveLayers).toBe(true);
    expect(p.provenance!.metadata.layerMapping).toEqual(layers.map((l,i)=>({
      layer:i,name:l.name,trackId:p.tracks[i].id,patternId:p.patterns[i].id,
      regionId:p.regions[i].id,noteIds:[p.patterns[i].notes[0].id],
    })));
    const reopened=openNbsx(saveNbsx(p));
    expect(reopened.provenance).toEqual(p.provenance);expect(attacks(reopened)).toEqual(attacks(p));
    // The file contains real notes, not links to a synthetic delay processor.
    reopened.patterns[2].notes[0].midi++;
    expect(reopened.patterns.map(pt=>pt.notes[0].midi)).toEqual([66,66,67,66]);
    const written=exportNbs(reopened,version,'bpm-7.5');
    const check=fromArrayBuffer(Uint8Array.from(written.bytes).buffer);
    expect(check.layers.all.map(l=>l.name)).toEqual(layers.map(l=>l.name));
    layers.forEach((l,i)=>{
      expect(check.layers.all[i].notes.getTicks).toEqual([2*i]);
      expect(check.layers.all[i].notes.all[2*i]).toMatchObject({velocity:l.volume,panning:l.pan-100,key:i===2?46:45});
    });
    expect(attacks(importNbs(written.bytes,'checked.nbs',options).project)).toEqual(attacks(reopened));
    expect(bytes).toEqual(original);
    for (const ordinary of [{},{preserveLayers:false}]) {
      const result=importNbs(bytes,'ordinary.nbs',ordinary);
      expect(result.project.tracks).toHaveLength(1);
      expect(result.project.provenance!.metadata).not.toHaveProperty('preserveLayers');
      expect(result.project.patterns[0].notes).toHaveLength(4);
      expect(result.diagnostics.map(d=>d.code)).toContain('nbs-layer-merge');
    }
  });
  it.each([0,1,2,3] as const)('v%s keeps same-pitch overlapping layers, blank separators and mixed layers in order',version=>{
    const bytes=nbsFixture({version,layers:[{name:'A'},{name:'A'},{name:''},{name:'Mix'}],
      notes:[{layer:0,tick:0,instrument:0},{layer:1,tick:0,instrument:0},
        {layer:3,tick:1,instrument:0},{layer:3,tick:3,instrument:1}]});
    const p=importNbs(bytes,'legacy.nbs',{preserveLayers:true}).project;
    expect(p.tracks.map(t=>t.name)).toEqual(['A','A','NBS 层 3','Mix']);
    expect(p.patterns.map(pt=>pt.notes.length)).toEqual([1,1,0,2]);
    expect(p.patterns[3].notes.map(n=>n.instrumentId)).toEqual(['harp','bass']);
    expect(attacks(p)).toEqual(attacks(importNbs(bytes,'merged.nbs').project));
    expect(new Set(p.patterns.flatMap(pt=>pt.notes.map(n=>n.id))).size).toBe(4);
  });
  it('retains locks, mute and solo; functional-only solo layers must not expose muted dry tracks',()=>{
    const bytes=nbsFixture({version:5,tempo:16,custom:[{name:'Tempo Changer'}],
      layers:[{locked:true},{locked:true},{},{},{solo:true}],
      notes:[...notes,{layer:4,tick:1,instrument:16,detune:250}]});
    const p=importNbs(bytes,'solo.nbs',options).project;
    expect(p.tracks.map(t=>[t.locked,t.muted,t.solo])).toEqual([
      [true,true,false],[true,true,false],[false,false,false],[false,false,false],[false,false,true],
    ]);
    expect(p.tempos).toEqual([{tick:0,bpm:120},{tick:120,bpm:125}]);
    expect(p.patterns.at(-1)!.notes).toHaveLength(0);
    expect(attacks(p)).toHaveLength(0);
    expect(attacks(p,true)).toEqual(attacks(importNbs(bytes,'merged.nbs',{grid:8}).project,true));
  });
  it('preserves custom timbre identity and the effective mix for deliberately different layer/note panning',()=>{
    const bytes=nbsFixture({version:6,custom:[{name:'Bell',soundFile:'mybell.ogg'}],layers,
      notes:notes.map(n=>({...n,instrument:20,pan:100,velocity:60,detune:-38}))});
    const p=importNbs(bytes,'custom.nbs',options).project;
    expect(p.tracks).toHaveLength(4);
    for (const [i,n] of flattenNotes(p).entries()) {
      expect(n.effectiveInstrument).toBe(p.instruments.at(-1)!.id);
      expect(n.effectivePan).toBeCloseTo((layers[i].pan-100)/200);
      expect(n.gain).toBeCloseTo(layers[i].volume*.006);
      expect(n.detune).toBe(-38);
    }
  });
  it('will not silently switch modes or create a project beyond the host track limit',()=>{
    const bytes=nbsFixture({version:5,layers,notes});
    for (const preserveLayers of [1,0,'false','true',null,{}]) {
      expect(()=>importNbs(bytes,'invalid.nbs',{preserveLayers} as NbsImportOptions)).toThrow('原始分层');
    }
    const huge=nbsFixture({version:5,layers:Array.from({length:10001},()=>({name:''})),notes:[]});
    expect(()=>importNbs(huge,'huge.nbs',options)).toThrow('1 万轨');
    expect(()=>importNbs(huge,'huge.nbs')).toThrow('1 万轨');
  });
});
