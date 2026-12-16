import { describe, expect, it } from 'vitest';
import { fromArrayBuffer } from '@nbsjs/core';
import { createProject, newNote, renderNoteEvents } from '../src/core/project';
import { createDefaultDelay } from '../src/core/delay';
import { exportNbs, importNbs } from '../src/core/nbs';

function song(bpm=137, ticks=[0,480,480000]) {
  const p=createProject('Playback timing');
  p.ppq=480; p.tempos=[{tick:0,bpm}];
  p.patterns[0].length=p.regions[0].length=520000;
  p.patterns[0].notes=ticks.map((t,i)=>({...newNote(t,65+i,60),velocity:.8}));
  return p;
}

const drift=(out:ReturnType<typeof exportNbs>)=>out.diagnostics.find(d=>d.code==='nbs-playback-drift');
// No production time functions: decode the actual file and integrate seconds
// through the wire rates, with a functional event taking effect at its column.
function decode(bytes:Uint8Array) {
  const song=fromArrayBuffer(Uint8Array.from(bytes).buffer);
  const tc=song.layers.all.filter(l=>l.name==='Tempo Changer').flatMap(l=>l.notes.getTicks.map(t=>{
    const pitch=l.notes.all[t].pitch;
    if(!pitch)throw Error('expected a nonzero changer');
    return [t,pitch] as const;
  }));
  const starts=song.layers.all.filter(l=>l.name!=='Tempo Changer').flatMap(l=>l.notes.getTicks);
  const seconds=(tick:number)=>{
    let rate=song.getTempo(),previous=0,s=0;
    for(const [col,pitch] of tc) {
      if(col>tick)break;
      s+=(col-previous)/rate;
      previous=col; rate=pitch/15;
    }
    return s+(tick-previous)/rate;
  };
  return {starts,tc,seconds,rate:song.getTempo()};
}
const ms=(s:number)=>(Math.abs(s)*1000).toFixed(2)+' ms';

describe('cumulative NBS playback drift, independent of column quantization',()=>{
  it.each([4,5,6] as const)('reports distant grid-aligned starts from the v%i header, without moving notes',v=>{
    const p=song(),before=structuredClone(p);
    const out=exportNbs(p,v,'bpm-7.5'),wire=decode(out.bytes);
    expect(wire.starts).toEqual([0,8,8000]);expect(wire.rate).toBe(18.27);
    const delta=wire.seconds(8000)-60000/137;
    expect(ms(delta)).toBe('79.90 ms');
    expect(drift(out)).toMatchObject({severity:'warning'});
    expect(drift(out)?.message).toContain('最大起音偏差 '+ms(delta)+'（格号 8000，比原谱早）');
    expect(out.diagnostics.some(d=>d.code==='nbs-quantization')).toBe(false);
    expect(drift(exportNbs(p,v,'bpm-5'))).toBeUndefined();
    expect(drift(exportNbs(p,v,18.27))).toBeUndefined();
    expect(p).toEqual(before);
  });

  it('does not conflate grid-only quantization, sub-ms shifts, silent notes or an exact changer override at zero with accumulated drift',()=>{
    const p=song(120,[0,479,480001]);
    const gridOnly=exportNbs(p,5,'bpm-7.5');
    expect(gridOnly.diagnostics.some(d=>d.code==='nbs-quantization')).toBe(true);
    expect(drift(gridOnly)).toBeUndefined();
    expect(drift(exportNbs(song(137,[0,480]),5,'bpm-7.5'))).toBeUndefined();
    const q=song();q.patterns[0].notes[2].velocity=.001;
    expect(drift(exportNbs(q,5,'bpm-7.5'))).toBeUndefined();
    const r=song();r.tempos.push({tick:450000,bpm:120});
    const exact=exportNbs(r,5,'bpm-7.5');
    expect(decode(exact.bytes).tc).toEqual([[0,274],[7500,240]]);
    expect(drift(exact)).toBeUndefined();
  });

  it('uses the encoded changer integer, not the requested BPM or rounded header',()=>{
    const p=song(120);p.tempos.push({tick:480,bpm:137.45});
    const out=exportNbs(p,5,'bpm-7.5'),wire=decode(out.bytes);
    expect(wire.tc).toEqual([[0,240],[8,274]]);
    const shift=wire.seconds(8000)-(.5+999*60/137.45);
    expect(shift).toBeGreaterThan(1);
    expect(drift(out)?.message).toContain('Tempo Changer');
    expect(drift(out)?.message).toContain('最大起音偏差 '+ms(shift)+'（格号 8000，比原谱晚）');
    const back=importNbs(out.bytes,'check.nbs',{grid:8}).project;
    expect(back.tempos).toEqual([{tick:0,bpm:120},{tick:back.ppq,bpm:137}]);
    expect(drift(exportNbs(back,5,'bpm-7.5'))).toBeUndefined();
  });

  it('uses the last control in one column, and separates the grid displacement from the timing of the encoded note',()=>{
    const p=song(120,[0,480,480059]);
    p.tempos.push({tick:481,bpm:60},{tick:510,bpm:150});
    const out=exportNbs(p,5,'bpm-7.5'),wire=decode(out.bytes);
    expect(wire.tc).toEqual([[0,240],[8,300]]);
    const source=(t:number)=>481/480*.5+29/480+(t-510)/480*.4;
    const at=wire.seconds(8000);
    expect(drift(out)?.message).toContain('同格时间偏差最大 '+ms(at-source(480000)));
    expect((source(480059)-at)*1000).toBeCloseTo(85.625,7);
    expect(drift(out)?.message).toContain('最大起音偏差 85.63 ms');
    expect(out.diagnostics.some(d=>d.code==='nbs-quantization')).toBe(true);
    expect(wire.starts).toEqual([0,8,8000]);
  });

  it('compares audible delayed onsets regardless of the layer display choice',()=>{
    const p=song(137,[0]);p.tracks[0].delay={...createDefaultDelay(),enabled:true,interval:250,tail:250,mode:'tail'};
    const before=structuredClone(p);
    expect(renderNoteEvents(p).notes).toHaveLength(2);
    const a=exportNbs(p,5,'bpm-7.5'),b=exportNbs(p,5,'bpm-7.5',{separateEchoLayers:true});
    expect(drift(a)?.message).toContain('最大起音偏差 '+ms(decode(a.bytes).seconds(2000)-15000/137));
    expect(drift(a)).toEqual(drift(b));expect(p).toEqual(before);
  });
});
