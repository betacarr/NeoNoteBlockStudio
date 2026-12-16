import { describe, expect, it } from 'vitest';
import { createDefaultDelay, previewDelayTaps } from '../src/core/delay';
import { createProject, newNote, renderNoteEvents } from '../src/core/project';
import { createTempoMap } from '../src/core/time';
import type { DelayEffect } from '../src/core/types';

function song(effect: Partial<DelayEffect> = {}) {
  const p=createProject('Tap preview');
  p.tempos=[{tick:0,bpm:125},{tick:p.ppq,bpm:66},{tick:p.ppq*3,bpm:99}];
  p.tracks[0].pan=.375;
  p.tracks[0].volume=.6;
  p.patterns[0].notes=[{...newNote(p.ppq/2,66,p.ppq*1.5),pan:.25,velocity:.725}];
  p.tracks[0].delay={...createDefaultDelay(),enabled:true,panAmount:.5,mode:'tail',interval:.25,tail:1.5,...effect};
  return p;
}

describe('Delay wet-tap display is computed by the playback plan',()=>{
  for(const timeUnit of ['beats','seconds'] as const)for(const mode of ['tail','gate'] as const){
    it(mode+' / '+timeUnit+' matches emitted taps including changing tempo, attack/decay and the first center tap',()=>{
      for(const panMode of [undefined,'relative','left-right','right-left','center-left','center-right'] as const){
        const p=song({timeUnit,mode,panMode,wet:.8,feedback:.6,attack:.3,decay:.5,sustain:.625,release:.5,releaseOffset:-.25});
        const original=structuredClone(p), timing=createTempoMap(p), [dry,...wet]=renderNoteEvents(p).notes;
        const duration=timeUnit==='beats'?dry.duration/p.ppq:timing.seconds(dry.absoluteTick+dry.duration)-timing.seconds(dry.absoluteTick);
        const plan=previewDelayTaps(p.tracks[0].delay!,duration,dry.effectivePan);
        expect(plan.state).toBe('ready');
        expect(plan.taps.length).toBeGreaterThan(2);
        expect(plan.taps.map(t=>[t.tap,t.factor,t.pan])).toEqual(wet.map(n=>[n.delaySource!.tap,n.delaySource!.factor,n.effectivePan]));
        for(const [i,tap] of plan.taps.entries()){
          expect(tap.elapsed).toBeCloseTo(timeUnit==='beats'?(wet[i].absoluteTick-dry.absoluteTick)/p.ppq:timing.seconds(wet[i].absoluteTick)-timing.seconds(dry.absoluteTick),10);
          expect(tap.factor).toBeCloseTo(wet[i].gain/dry.gain,12);
        }
        expect(p).toEqual(original);
      }
    });
  }
  it('handles bypass, silence, short tails and invalid timing without manufacturing a dot or throwing in the inspector',()=>{
    const d=song().tracks[0].delay!;
    for(const patch of [{enabled:false},{wet:0},{feedback:0},{tail:.24999},{mode:'gate',sustain:0,attack:0,decay:0}] as const){
      expect(previewDelayTaps({...d,...patch},1,.3).taps).toEqual([]);
    }
    expect(previewDelayTaps({...d,interval:0},1,.3).state).toBe('invalid');
    expect(previewDelayTaps(d,Infinity,.3).state).toBe('invalid');
    expect(previewDelayTaps(d,1,NaN).state).toBe('invalid');
    expect(previewDelayTaps({...d,tail:.25},1,.3).taps).toEqual([{tap:1,elapsed:.25,factor:.25,pan:-.2}]);
  });
  it('applies the actual 4096-tap ceiling, avoids phantom underflow taps and keeps nested edge conditions bounded',()=>{
    const p=song({feedback:1,interval:1/128,tail:32,mode:'tail',panMode:'center-right'});
    const d=p.tracks[0].delay!;
    const plan=previewDelayTaps(d,2,1);
    expect(plan.state).toBe('ready'); expect(plan.taps).toHaveLength(4096);
    expect(plan.taps.at(-1)).toEqual({tap:4096,elapsed:32,factor:.5,pan:.5});
    d.tail+=1/128;
    expect(previewDelayTaps(d,2,1)).toEqual({state:'limit',taps:[]});
    expect(()=>renderNoteEvents(p)).toThrow('4096');
    d.tail=32; d.feedback=.02;
    const shortened=previewDelayTaps(d,2,1);
    expect(shortened.taps.length).toBeLessThan(200);
    expect(shortened.taps.length).toBe(renderNoteEvents(p).notes.length-1);
    expect(shortened.taps.every(t=>t.factor>0)).toBe(true);
  });
});
