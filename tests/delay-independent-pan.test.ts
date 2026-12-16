import { describe, expect, it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { createDefaultDelay, validateDelayEffect } from '../src/core/delay';
import { newNote, createProject, renderNoteEvents, validateProject } from '../src/core/project';
import { saveNbsx, openNbsx } from '../src/core/container';
import { exportNbs, importNbs } from '../src/core/nbs';
import { exportMidi } from '../src/core/midi';
import type { DelayPanMode } from '../src/core/types';

function song(panMode?:DelayPanMode) {
  const p=createProject('Routing');
  p.tempos=[{tick:0,bpm:120}];
  const t=p.tracks[0];
  t.pan=.5;t.volume=.8;
  t.delay={...createDefaultDelay(),enabled:true,timeUnit:'beats',mode:'tail',interval:.25,tail:1.25,
    feedback:.75,wet:.8,panAmount:.5,...(panMode?{panMode}:{})};
  p.patterns[0].notes=[{...newNote(0,66),pan:.25,velocity:.9},{...newNote(240,61),pan:-1,velocity:.5}];
  return p;
}
const wetOrders = [
  ['left-right',[-.5,.5,-.5,.5,-.5]],
  ['right-left',[.5,-.5,.5,-.5,.5]],
  ['center-left',[0,-.5,.5,-.5,.5]],
  ['center-right',[0,.5,-.5,.5,-.5]],
] as const;
const groups=(p:ReturnType<typeof song>)=>{
  const byTick=new Map<number,number[]>();
  for(const n of renderNoteEvents(p).notes){
    const source=n.delaySource?.occurrenceTick ?? n.absoluteTick;
    const group=byTick.get(source)??[];group.push(n.effectivePan);byTick.set(source,group);
  }
  return [...byTick];
};

describe('independent wet stereo, no change to the original dry mix',()=>{
  it.each(wetOrders)('%s restarts for each note and loop, across tempo changes and overlapping tails',(order,expected)=>{
    const p=song(order),q=p.ppq;p.patterns[0].length=q;p.regions[0].length=2*q;p.regions[0].loop=true;
    p.tempos.push({tick:240,bpm:90});
    const before=structuredClone(p);
    const timing=(src:typeof p)=>renderNoteEvents(src).notes.map(n=>[n.absoluteTick,n.midi,n.duration,n.detune,n.gain,n.velocity,n.effectiveInstrument]);
    const baseline=structuredClone(p);delete baseline.tracks[0].delay!.panMode;
    expect(groups(p)).toEqual([[0,[.75,...expected]],[240,[-.5,...expected]],[q,[.75,...expected]],[q+240,[-.5,...expected]]]);
    expect(timing(p)).toEqual(timing(baseline));
    expect(exportMidi(p).bytes).toEqual(exportMidi(baseline).bytes);
    expect(p).toEqual(before);validateProject(p);
    const restored=openNbsx(saveNbsx(p));expect(restored.tracks[0].delay).toEqual(p.tracks[0].delay);
    restored.tracks[0].pan=-1;restored.patterns[0].notes[0].pan=-1;
    expect(groups(restored)).toEqual([[0,[-1,...expected]],[240,[-1,...expected]],[q,[-1,...expected]],[q+240,[-1,...expected]]]);
    restored.tracks[0].delay!.panAmount=0;
    expect(groups(restored).every(([,v])=>v.every((x,i)=>x===(i===0?-1:0)))).toBe(true);
  });

  it.each(wetOrders)('%s writes compact and editable NBS with equal gains and independent effective panning',(order,expected)=>{
    const p=song(order);p.patterns[0].notes.length=1;
    const all=[.75,...expected];
    const read=(separateEchoLayers:boolean)=>{
      const bytes=exportNbs(p,5,'bpm-7.5',{separateEchoLayers}).bytes;
      const wire=fromArrayBuffer(Uint8Array.from(bytes).buffer);
      expect(wire.layers.all).toHaveLength(separateEchoLayers?6:1);
      const events=wire.layers.all.flatMap(l=>l.notes.getTicks.map(t=>{
        const n=l.notes.all[t];
        if(l.stereo===undefined || n.panning===undefined || !l.volume || !n.velocity)throw Error('expected audible wire values');
        return [t,l.stereo?(l.stereo+n.panning)/2:n.panning,n.velocity*l.volume/100];
      })).sort(([a],[b])=>a-b);
      expect(events.map(e=>e[1])).toEqual(all.map(v=>v*100));
      expect(events.map(e=>e[0])).toEqual([0,2,4,6,8,10]);
      const back=importNbs(bytes,'check.nbs',{preserveLayers:true,grid:8}).project;
      expect(renderNoteEvents(back).notes.map(n=>n.effectivePan)).toEqual(all);
      return events;
    };
    expect(read(false)).toEqual(read(true));
  });

  it('keeps pre-existing relative voices, missing width and clipped dry values unchanged',()=>{
    const p=song(),q=structuredClone(p);q.tracks[0].delay!.panMode='relative';
    expect(renderNoteEvents(p)).toEqual(renderNoteEvents(q));
    expect(groups(p)[0]).toEqual([0,[.75,.25,1,.25,1,.25]]);
    q.tracks[0].pan=1;
    expect(groups(q)[0]).toEqual([0,[1,.5,1,.5,1,.5]]);
    delete q.tracks[0].delay!.panAmount;
    expect(groups(q)[0]).toEqual([0,[1,1,1,1,1,1]]);
    q.tracks[0].delay!.panMode='right-left';
    expect(groups(q)[0]).toEqual([0,[1,0,0,0,0,0]]);
  });

  it('does not treat unknown serialized mode data as a valid mode',()=>{
    for(const panMode of ['',false,null,42,'乾声','other']){
      const p=song();Object.assign(p.tracks[0].delay!,{panMode});
      expect(validateDelayEffect(p.tracks[0].delay)).toBe(false);
      expect(()=>validateProject(p)).toThrow('Delay');
      expect(()=>exportNbs(p)).toThrow('Delay');
    }
  });
});
