import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DelayEffect, Project } from '../src/core/types';
import { createDefaultDelay } from '../src/core/delay';
import { previewFishbone, fishboneRows, referenceFishbone } from '../src/core/fishbone-preview';
import { occurrenceId, projectMultiRoll } from '../src/core/multi-roll';
import { createProject, newNote, newTrack, renderNoteEvents } from '../src/core/project';
import { createTempoMap } from '../src/core/time';

function phrase(patch:Partial<DelayEffect>={}){
  const p=createProject('Measured layout');
  p.tracks[0].delay={...createDefaultDelay(),enabled:true,mode:'tail',timeUnit:'seconds',
    interval:.3,tail:1.2,wet:1,feedback:.75,panMode:'left-right',panAmount:.7,...patch};
  p.patterns[0].notes=[{...newNote(0,60,960),velocity:1}];
  return p;
}
const current=(p:Project,sideOnly=false)=>previewFishbone(p,{track:p.tracks[0],region:p.regions[0],selectedNotes:new Set()},sideOnly);
const hash=(o:unknown)=>createHash('sha256').update(JSON.stringify(o)).digest('hex');

describe('Delay to physical double-fishbone inspector',()=>{
  it('rebuilds the complete released GameTest case, not just its graph or a count',()=>{
    const view=referenceFishbone(),out=view.geometry!.output!;
    // Hash the in-memory local, ordered blocks and every state (including
    // wire connections and repeater directions), then all hit predictions.
    expect(hash(out.cells)).toBe('5bfd1b409cf555d9fc5551e69e21186eb67cbe58f3ba711c840c8392c3b0a3b3');
    expect(hash(out.hits)).toBe('9a35f35e79259e8af52c8e8d49bdefbd1e46333f20e698c511f1501de545bf01');
    expect(hash(out)).toBe('e619c94ab9860f90f3d654cb64c3742ca3f1406036431db281792cef65f59635');
    expect(out.button).toEqual([0,1,28]);
    expect(out.cells.length).toBe(868);
    const display=fishboneRows(view);
    expect(display.map(r=>r.hit)).toEqual(out.hits);
    expect(display.filter(r=>r.hit!.renewals)).toHaveLength(8);
    expect(display.filter(r=>r.branch)).toHaveLength(16);
    for(const r of display){
      const hit=r.hit!;
      expect(hit.buttonGT).toBe(2+2*(hit.spineRT+hit.phaseRT+hit.renewals));
      expect(hit.onsetMs).toBe(100*hit.rt);
      const cell=out.cells.find(c=>String(c.p)===String(hit.position));
      expect(cell).toMatchObject({name:'minecraft:note_block',properties:{instrument:hit.instrument,note:String(hit.pitch)}});
      if(r.tap){
        expect(r.branch?.extensionRT).toBe(hit.renewals);
        expect(r.branch?.estimatedAmplitude).toBe(hit.estimate);
      }
    }
  });
  it('follows the selected source, uses the same polarities as NBS playback, and does not mutate the project',()=>{
    const p=phrase();p.tracks[0].locked=true;
    p.patterns[0].notes.unshift({...newNote(48,66),instrumentId:'bit',velocity:.875});
    const copy=structuredClone(p);
    expect(current(p).note?.pitch).toBe(6);
    const v=previewFishbone(p,{track:p.tracks[0],region:p.regions[0],selectedNotes:new Set(),firstNote:p.patterns[0].notes[0]});
    expect(v.note).toMatchObject({pitch:12,instrument:'bit',dryY:88});
    expect(v.tick).toBe(48);
    expect(fishboneRows(v).map(r=>[r.side,r.onsetMs,r.target])).toEqual(
      ['D','L','R','L','R'].map((s,tap)=>[s,300*tap,.875*.75**tap]));
    expect(v.geometry?.output?.hits).toHaveLength(5);
    expect(p).toEqual(copy);
  });
  it('treats dry-pan approximation as an explicit local opt-in and never applies that pan to wet taps',()=>{
    const p=phrase(),base=current(p);
    p.tracks[0].pan=-.9;p.patterns[0].notes[0].pan=.2;
    const dry=current(p);expect(dry.issue).toMatch(/偏移一格/);expect(dry.geometry?.output).toBeUndefined();
    const accepted=current(p,true);expect(accepted.geometry?.output?.hits[0].dryPan).toBeCloseTo(-.7);
    expect(accepted.geometry?.placed).toEqual(base.geometry?.placed);
    expect(accepted.geometry?.output?.hits.slice(1)).toEqual(base.geometry?.output?.hits.slice(1));
    p.tracks[0].delay!.panMode='right-left';
    const reversed=current(p,true);expect(fishboneRows(reversed).map(r=>r.side)).toEqual(['D','R','L','R','L']);
    expect(reversed.geometry?.placed.map(b=>b.previewPan)).toEqual([.7,-.7,.7,-.7]);
    expect(current(p).geometry?.output).toBeUndefined();
    p.tracks[0].delay!.panMode='relative';expect(current(p,true).issue).toMatch(/跟随原音/);
  });
  it('respects gate envelopes on the actual tempo map and retains off-grid and centered failures instead of snapping or dropping',()=>{
    const p=phrase({mode:'gate',timeUnit:'beats',interval:.5,attack:.75,decay:.25,sustain:.75,release:.75,panMode:'center-right'});
    p.tempos=[{tick:0,bpm:120},{tick:p.ppq,bpm:100}];
    const n=p.patterns[0].notes[0];n.tick=p.ppq/2;n.duration=2*p.ppq;
    const timing=createTempoMap(p);
    const wet=renderNoteEvents(p).notes.filter(e=>e.delaySource);
    const view=current(p), rows=fishboneRows(view);
    expect(view.geometry?.output).toBeUndefined();expect(view.issue).toMatch(/居中/);
    expect(rows.length).toBe(wet.length+1);
    for(const [i,note] of wet.entries()){
      const r=rows[i+1];
      expect(r.target).toBe(note.gain);expect(r.side).toBe(note.effectivePan<0?'L':note.effectivePan>0?'R':'C');
      expect(r.onsetMs).toBeCloseTo(1000*(timing.seconds(note.absoluteTick)-timing.seconds(n.tick)),6);
    }
    expect(rows[1].problem).toMatch(/居中/);expect(rows[1].branch).toBeUndefined();
    expect(rows.map(r=>r.onsetMs)).toEqual([0,250,550,850,1150,1450]);
    expect(rows[2].drift).toBe(50);expect(rows[2].problem).toMatch(/100 ms/);
    const center=current(phrase({panAmount:0}));
    expect(center.geometry?.skipped.length).toBe(4);expect(fishboneRows(center)).toHaveLength(5);
    const off=current(phrase({interval:.251}));expect(off.issue).toMatch(/100 ms/);
    expect(fishboneRows(off)[1]).toMatchObject({onsetMs:251,drift:49});
    expect(off.geometry?.output).toBeUndefined();
  });
  it('uses only the first eligible loop onset or the exact selected occurrence; does not substitute a different track',()=>{
    const p=phrase({timeUnit:'beats',interval:.5,tail:2}),a=p.regions[0],pat=p.patterns[0];
    a.offset=480;a.length=3000;a.loop=true;pat.length=960;
    const t=newTrack('Other',1);p.tracks.push(t);
    const b={...a,id:'r2',trackId:t.id};p.regions.push(b);
    p.tempos=[{tick:0,bpm:100},{tick:1440,bpm:75}];
    const multi=projectMultiRoll(p,new Set([a.id,b.id]),a.id)!;
    const noteId=pat.notes[0].id;
    const selected=(region:typeof a)=>previewFishbone(p,{track:p.tracks[0],region:a,
      multi,selectedNotes:new Set([occurrenceId(region,2,noteId)])});
    expect(current(p).tick).toBe(480);
    expect(fishboneRows(current(p))[1].onsetMs).toBe(300);
    expect(selected(a).tick).toBe(1440);expect(fishboneRows(selected(a))[1].onsetMs).toBe(400);
    expect(selected(b).issue).toMatch(/不在当前轨/);
    const p2=phrase();p2.regions[0].offset=240;
    expect(current(p2).issue).toMatch(/没有可预览/);
  });
  it('does not expand a long song, an enormous loop or an unbounded effect',()=>{
    const p=phrase();p.regions[0].length=1e11;p.regions[0].loop=true;
    expect(current(p).geometry?.output?.hits).toHaveLength(5);
    expect(current(phrase({feedback:1,interval:.001,tail:256})).issue).toMatch(/回声数量/);
    expect(current(phrase({feedback:1,interval:.001,tail:.05})).issue).toMatch(/32/);
    expect(current(phrase({interval:4,tail:12})).issue).toMatch(/11.5/);
  });
  it('does not silently remap unsupported voices, height, pitch, gain or inactive sources',()=>{
    const settings:Array<[(p:Project)=>void,RegExp]>=[
      [p=>{p.tracks[0].instrumentId='bell';},/音色/],
      [p=>{p.tracks[0].drumPresetId='kit';},/鼓组/],
      [p=>{p.instruments[0].assetId='custom';},/音色/],
      [p=>{p.patterns[0].notes[0].height=10;},/高度/],
      [p=>{p.patterns[0].notes[0].detune=2;},/微调/],
      [p=>{p.patterns[0].notes[0].midi=90;},/音高/],
      [p=>{p.tracks[0].volume=.5;},/干声力度/],
      [p=>{p.tracks[0].volume=0;},/音量/],
      [p=>{p.tracks[0].delay!.enabled=false;},/旁路/],
      [p=>{p.tracks[0].delay!.tail=.3;},/只有一侧/],
      [p=>{p.tracks[0].muted=true;},/静音/],
      [p=>{p.regions[0].muted=true;},/静音/],
      [p=>{p.patterns[0].notes=[];},/没有可预览/],
      [p=>{p.tracks[0].delay!.feedback=1;},/支路无法/],
    ];
    for(const [edit,message] of settings){
      const p=phrase();edit(p);const before=structuredClone(p);
      const v=current(p);expect(v.issue).toMatch(message);expect(v.geometry?.output).toBeUndefined();
      expect(p).toEqual(before);
    }
  });
});
