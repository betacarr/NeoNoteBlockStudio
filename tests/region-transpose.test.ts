import { describe,it,expect } from 'vitest';
import { produce } from 'immer';
import { parseMidi } from 'midi-file';
import { createProject,newNote,newTrack } from '../src/core/project';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx, saveNbsx } from '../src/core/container';
import { exportArchivedMidi } from '../src/core/midi-export';
import { commitRegionTranspose, openTransposeSource, planRegionTranspose } from '../src/core/region-transpose';
import type { Project, StoredMidiEvent } from '../src/core/types';

function fixture() {
  const p=createProject();
  p.tracks=[newTrack('High'),newTrack('Low',1,'bass')];
  p.instruments.find(i=>i.id==='bass')!.rootMidi=42;
  p.patterns=[
    {id:'pa',name:'High',length:3840,notes:[newNote(0,70),newNote(120,53),{...newNote(240,78),detune:1},
      {...newNote(600,65),velocity:0},{...newNote(720,64),instrumentId:'hat'},newNote(1080,82)]},
    {id:'pb',name:'Low',length:3840,notes:[newNote(0,42),{...newNote(480,56),instrumentId:'harp'}]},
  ];
  p.regions=p.tracks.map((t,i)=>({trackId:t.id,id:'r'+i,patternId:p.patterns[i].id,start:i*960,offset:i?0:120,length:960,loop:false}));
  return p;
}
const open=(p:Project,ids=p.regions.map(r=>r.id))=>openTransposeSource(p,new Set(ids));
const check=(p:Project,semi:number,ids?:string[])=>planRegionTranspose(open(p,ids),semi);
const move=(p:Project,semi:number,ids?:string[],warn=false)=>produce(p,d=>{commitRegionTranspose(d,check(p,semi,ids),warn);});
const msg=(event:StoredMidiEvent['event'],tick=0,order=2)=>({id:'e-'+order,order,tick,event});

describe('transpose regions by one interval',()=>{
  it('intersects instrument ranges per effective instrument including detune, not the track label',()=>{
    const p=fixture();
    const s=open(p);
    expect([s.noteIds.size,s.clips,s.cropped,s.silent,s.drums]).toEqual([4,2,2,1,1]);
    expect([s.commonMin,s.commonMax]).toEqual([1,-1]);
    const plan=check(p,1);
    expect([plan.before,plan.outside]).toEqual([2,1]);
    expect(plan.range.map(r=>[r.name,r.before,r.after])).toEqual([['High',2,1],['Low',0,0]]);
    const original=structuredClone(p);
    expect(()=>move(p,1)).toThrow(/核对/);
    expect(p).toEqual(original);
    const out=move(p,1,undefined,true);
    expect(out.patterns[0].notes.map(n=>n.midi)).toEqual([70,54,79,65,64,82]);
    expect(out.patterns[1].notes.map(n=>n.midi)).toEqual([43,57]);
    expect(out.regions).toEqual(p.regions);
    expect(out.patterns[0].notes[2].detune).toBe(1);
  });
  it('preserves relative octaves and unmoved notes, with a single undo, reopen and no format extension',()=>{
    const p=fixture();
    p.patterns[0].notes[2].midi=76;
    const s=open(p), plan=planRegionTranspose(s,1);
    expect([s.commonMin,s.commonMax]).toEqual([1,1]);
    const session=new ProjectSession(p), rev=session.revision;
    session.transact({origin:'user',label:'transpose'},draft=>{commitRegionTranspose(draft,plan);});
    expect(session.revision).toBe(rev+1);
    const saved=openNbsx(saveNbsx(session.project));
    const expected=structuredClone(p);
    for (const pt of expected.patterns) for (const n of pt.notes) if (s.noteIds.has(n.id)) n.midi++;
    expect(saved.patterns).toEqual(expected.patterns);
    expect(saved.regions).toEqual(expected.regions);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toEqual(expected.patterns);
  });
  it('leaves channel 10 and percussion alone; implicit channel 10 fallback requires a warning, not silent omission',()=>{
    const p=fixture();p.tracks[1].midiChannel=9;
    const out=move(p,2,undefined,true);
    expect(out.patterns[1]).toEqual(p.patterns[1]);
    expect(open(p).drums).toBe(3);
    const q=fixture();
    q.tracks.splice(1,0,...Array.from({length:8},(_,i)=>newTrack('pad'+i)));
    expect(open(q).implicitChannelRows).toEqual(['Low']);
    expect(()=>move(q,1,['r1'])).toThrow(/通道/);
    expect(move(q,1,['r1'],true).patterns[1].notes[0].midi).toBe(43);
  });
  it('leaves mapped kit keys, MIDI position and original preset untouched',()=>{
    const p=fixture();
    p.tracks[1].drumPresetId='kit';
    p.drumPresets=[{id:'kit',name:'Kit',mappings:[{id:'map42',trigger:42,name:'Kick',notes:[
      {id:'hit',instrumentId:'basedrum',midi:55,offsetBeats:0,durationBeats:.25,velocity:.8},
    ]}]}];
    p.patterns[1].notes.pop();
    expect(()=>open(p,['r1'])).toThrow(/没有可移调/);
    const out=move(p,1,undefined,true);
    expect(out.patterns[1]).toBe(p.patterns[1]);expect(out.drumPresets).toBe(p.drumPresets);
  });
  it('does not truncate, round, fold or partially apply invalid transpositions',()=>{
    const p=fixture(), before=structuredClone(p),s=open(p);
    for (const semi of [NaN,2.6,-128,128,Infinity]) expect(()=>planRegionTranspose(s,semi)).toThrow(/整数/);
    for (const semi of [-43,50]) expect(()=>move(p,semi,undefined,true)).toThrow(/MIDI 0/);
    for (const semi of [-22,31]) expect(()=>move(p,semi,undefined,true)).toThrow(/NBS/);
    expect(commitRegionTranspose(p,check(p,0))).toBe(false);
    expect(()=>commitRegionTranspose(structuredClone(p),check(p,1),true)).toThrow(/变化/);
    expect(p).toEqual(before);
  });
  it('rejects hidden, locked, filtered, stale, audio, shared and loop targets as a unit',()=>{
    const p=fixture();
    expect(()=>open(p,['r0','gone'])).toThrow(/变化/);
    expect(()=>openTransposeSource(p,new Set(['r0','r1']),'harp')).toThrow(/隐藏/);
    p.tracks[1].locked=true;expect(()=>open(p)).toThrow(/锁定/);p.tracks[1].locked=false;
    p.tracks[1].kind='audio';expect(()=>open(p)).toThrow(/音频/);delete p.tracks[1].kind;
    p.arrangementTrackGroups=[{id:'g',name:'g',collapsed:true,trackIds:[p.tracks[1].id]}];
    expect(()=>open(p)).toThrow(/折叠/);delete p.arrangementTrackGroups;
    p.regions[1].loop=true;expect(()=>open(p)).toThrow(/循环/);p.regions[1].loop=false;
    p.regions.push({...p.regions[1],id:'alias',start:4992});
    expect(()=>open(p,['r0','r1'])).toThrow(/共享/);
  });
  it('checks unselected clips on another MIDI track, including hidden loop occurrences, but not unrelated channels',()=>{
    const p=fixture();
    p.tracks[1].locked=true;
    p.patterns[0].notes=[newNote(600,62)];
    p.patterns[1].notes=[newNote(0,64)];
    p.regions[1].start=0;p.regions[1].loop=true;p.patterns[1].length=480;
    p.tracks[1].midiChannel=0;
    expect(()=>move(p,2,['r0'])).toThrow(/重叠/);
    p.tracks[1].midiChannel=1;
    expect(move(p,2,['r0']).patterns[0].notes[0].midi).toBe(64);
  });
  it('blocks reversed note-off order and preserves a clean seam and an existing internal unison',()=>{
    const p=fixture();
    p.regions[1].trackId=p.tracks[0].id;
    p.patterns[0].notes=[newNote(600,62,480),newNote(600,62,480)];
    p.patterns[1].notes=[newNote(0,64)];
    const out=move(p,2,['r0']);
    expect(out.patterns[0].notes.map(n=>n.midi)).toEqual([64,64]);
    const q=structuredClone(p);
    q.regions[1].offset=1200;q.patterns[1].notes[0].tick=1200;
    expect(()=>move(q,2,['r0'])).toThrow(/收音/);
  });
  it('preserves channel controllers, bend, note-off velocity and actual wire order except the transposed key',()=>{
    const p=createProject();
    const pt=p.patterns[0];
    pt.notes=[{...newNote(0,61,480),midiSource:{onOrder:3,offOrder:7,releaseVelocity:51}}];
    pt.midiEvents=[msg({type:'controller',channel:0,deltaTime:0,controllerType:11,value:75}),
      msg({type:'pitchBend',channel:0,deltaTime:0,value:72},120,4),
      msg({type:'keySignature',deltaTime:0,meta:true,key:1,scale:0},0,1)];
    const s=open(p);
    expect(s.pitchBend && s.references).toBe(true);
    expect(()=>move(p,3)).toThrow(/核对/);
    const out=move(p,3,undefined,true);
    const before=parseMidi(exportArchivedMidi(p).bytes), after=parseMidi(exportArchivedMidi(out).bytes);
    for (const track of before.tracks) for (const e of track) if (e.type==='noteOn'||e.type==='noteOff') e.noteNumber+=3;
    expect(after).toEqual(before);
  });
  it('rejects a mutating selection without writing another track',()=>{
    const p=fixture(),ids=new Set(['r0']),draft=structuredClone(p);
    const s=openTransposeSource(p,ids);
    const preview=planRegionTranspose(s,2);
    ids.clear();ids.add('r1');
    expect(()=>commitRegionTranspose(p,preview,true)).toThrow(/对象已变化/);
    expect(p).toEqual(draft);
  });
  it('computes a whole-score common range without folding the 20000 source notes',()=>{
    const p=createProject(),length=20000;
    p.patterns[0].length=p.regions[0].length=length;
    p.patterns[0].notes=Array.from({length},(_,i)=>newNote(i,53+i%25,12));
    const s=open(p);
    expect([s.commonMin,s.commonMax]).toEqual([1,1]);
    const plan=planRegionTranspose(s,1);
    expect([plan.before,plan.outside]).toEqual([800,0]);
    const out=produce(p,d=>{commitRegionTranspose(d,plan);});
    expect(out.patterns[0].notes.every((n,i)=>n.id===p.patterns[0].notes[i].id && n.midi===54+i%25)).toBe(true);
  });
  it('refuses key-bound archived messages on the affected MIDI bus even if they belong to an unselected owner',()=>{
    const p=fixture();p.tracks[1].midiChannel=0;
    for (const event of [
      msg({type:'noteAftertouch',channel:1,deltaTime:0,noteNumber:62,amount:99}),
      msg({type:'noteOff',channel:1,deltaTime:0,noteNumber:62,velocity:47}),
      msg({type:'sysEx',deltaTime:0,data:[0x7e,0x7f,9,1,0xf7]}),
    ]) {
      p.patterns[1].midiEvents=[event];
      expect(()=>open(p,['r0'])).toThrow(/触后|专属/);
    }
  });
});
