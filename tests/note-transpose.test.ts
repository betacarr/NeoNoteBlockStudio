import { describe,expect,it } from 'vitest';
import { produce } from 'immer';
import { arrangementTrackVisibility } from '../src/core/arrangement-track-visibility';
import { createProject,newNote,newTrack } from '../src/core/project';
import { focusRollSource, projectMultiRoll } from '../src/core/multi-roll';
import { noteScopeSource, planNoteSelection } from '../src/core/note-filter';
import { commitRegionTranspose,openTransposeSource,planRegionTranspose,type TransposeNotes } from '../src/core/region-transpose';
import { ProjectSession } from '../src/core/session/session';
import { openNbsx, saveNbsx } from '../src/core/container';
import type { Project } from '../src/core/types';

const note=(id:string,tick:number,midi:number,duration=120)=>({...newNote(tick,midi,duration),id});
function score() {
  const p=createProject();
  p.tracks=['High','Answer','Kit','Reference'].map((t,i)=>newTrack(t,i));
  p.tracks[2].midiChannel=9;
  p.tracks[3].locked=true;
  p.patterns=[
    [note('crop',0,96),note('chord',120,67),note('high',120,80),note('other',600,53),
      {...note('hat-note',720,79),instrumentId:'hat'},{...note('zero',840,82),velocity:0}],
    [{...note('answer',0,78),detune:1},note('reply',240,67)],
    [note('tom',360,46)],
    [note('ref',0,80)],
  ].map((notes,i)=>({id:'p'+i,name:'Pattern '+i,length:1920,notes}));
  p.regions=p.tracks.map((t,i)=>({trackId:t.id,id:'r'+i,patternId:'p'+i,start:i*960,
    offset:i===0?120:0,length:1440,loop:false}));
  return p;
}
function scoped(p:Project, wanted:string[]=[],mode:'multi'|'single'|'isolated'='multi') {
  const clips=new Set(p.regions.map(r=>r.id)),primaryId=p.regions[0].id;
  const full=mode==='single'?undefined:projectMultiRoll(p,clips,primaryId)!;
  const roll=mode==='isolated'?focusRollSource(full!):full;
  const targets=new Set(wanted);
  const ids=roll?new Set([...roll.byId].filter(([,hit])=>targets.has(hit.original.id)).map(([id])=>id)):targets;
  const selection:TransposeNotes={primaryId,ids,roll};
  return {clips,selection,ids};
}
function open(p:Project,wanted:string[],mode?:'multi'|'single'|'isolated') {
  const {clips,selection}=scoped(p,wanted,mode);
  return openTransposeSource(p,clips,'',selection);
}

describe('transpose only the selected, safely editable notes',()=>{
  it('maps projected ids and local offsets to precisely the selected high notes; one history entry + reopen',()=>{
    const p=score(),{selection,clips}=scoped(p);
    const visible=arrangementTrackVisibility(p).editable;
    const view=noteScopeSource(p,'r0',selection.ids,visible,selection.roll);
    const plan=planNoteSelection(view,{scope:'roll',mode:'replace',rule:{kind:'block-range',issue:'high'}});
    const s=openTransposeSource(p,clips,'',{...selection,ids:plan.next});
    expect([...s.noteIds]).toEqual(['high','answer']);
    expect([s.clips,s.commonMax,s.highest]).toEqual([2,-2,80]);
    const preview=planRegionTranspose(s,-2);
    expect([preview.before,preview.outside]).toEqual([2,0]);
    const session=new ProjectSession(p), start=session.revision;
    session.transact({origin:'user',label:'correct selected'},d=>{commitRegionTranspose(d,preview);});
    const expected=structuredClone(p);expected.patterns[0].notes[2].midi=78;expected.patterns[1].notes[0].midi=76;
    expect(session.project.patterns).toStrictEqual(expected.patterns);
    expect(session.project.regions).toStrictEqual(p.regions);
    expect(session.revision).toBe(start+1);
    expect(openNbsx(saveNbsx(session.project)).patterns).toEqual(expected.patterns);
    session.undo();expect(session.project).toStrictEqual(p);
    session.redo();expect(session.project.patterns).toStrictEqual(expected.patterns);
  });
  it('preserves selected silent / percussion notes and all untouched chord tones',()=>{
    const p=score(),s=open(p,['zero','tom','hat-note','chord']);
    expect([s.clips,s.drums,s.silent,s.lowest,s.highest]).toEqual([1,2,1,67,67]);
    const out=produce(p,d=>{commitRegionTranspose(d,planRegionTranspose(s,2));});
    expect(out.patterns[0].notes.map(n=>n.midi)).toEqual([96,69,80,53,79,82]);
    expect(out.patterns.slice(1)).toEqual(p.patterns.slice(1));
    expect(()=>open(p,['zero','tom','hat-note'])).toThrow(/没有可移调/);
  });
  it('preserves piano isolation and handles the original single pattern without projections',()=>{
    const p=score();
    for (const mode of ['single','isolated'] as const) {
      const s=open(p,['high'],mode);
      expect([...s.noteIds]).toEqual(['high']);
      expect([s.commonMin,s.commonMax]).toEqual([-26,-2]);
      expect(planRegionTranspose(s,-2).outside).toBe(0);
    }
    expect(()=>open(p,['crop','high'],'single')).toThrow(/裁剪/);
    expect(()=>open(p,['vanished'],'single')).toThrow(/选区/);
    expect(()=>open(p,[])).toThrow(/选择音符/);
  });
  it('refuses defective target sets atomically, without blacklisting unrelated siblings',()=>{
    const p=score();
    p.regions[1].loop=true;
    expect(()=>open(p,['high','answer'])).toThrow(/循环/);
    expect(()=>open(p,['high','ref'])).toThrow(/锁定/);
    p.regions[1].loop=false;
    p.regions.push({...p.regions[1],id:'alias',start:3200});
    expect(()=>open(p,['high','answer'])).toThrow(/共享/);
    expect(open(p,['high']).noteIds.size).toBe(1);
    const {clips,selection}=scoped(p,['high']);
    p.tracks[0]={...p.tracks[0],locked:true};
    expect(()=>openTransposeSource(p,clips,'',selection)).toThrow(/变化|锁定/);
    expect(()=>open(p,['high'])).toThrow(/锁定/);
  });
  it('refuses stale note sets, stale links and stale project state',()=>{
    const p=score(),{clips,selection,ids}=scoped(p,['high']);
    const s=openTransposeSource(p,clips,'',selection),plan=planRegionTranspose(s,-2);
    const prev=structuredClone(p);
    expect(()=>commitRegionTranspose(prev,plan)).toThrow(/变化/);
    ids.clear();ids.add([...selection.roll!.byId].find(([,h])=>h.original.id==='chord')![0]);
    expect(()=>commitRegionTranspose(p,plan)).toThrow(/变化/);
    clips.delete('r0');
    expect(()=>openTransposeSource(p,clips,'',selection)).toThrow(/变化/);
    expect(p).toEqual(prev);
  });
  it('protects same-key attacks and seam order in the same clip and hidden MIDI channels',()=>{
    const p=score();
    const apply=()=>commitRegionTranspose(p,planRegionTranspose(open(p,['high']),-2),true);
    p.patterns[0].notes[1].midi=78;
    expect(apply).toThrow(/同通道/);
    p.patterns[0].notes[1].midi=67;
    p.regions[3].start=120;p.regions[3].loop=true;
    p.tracks[3].midiChannel=0;p.patterns[3].notes[0].midi=78;
    expect(apply).toThrow(/同通道/);
    p.regions[3].start=121;
    expect(apply()).toBe(true);
  });
  it('never compresses intervals: NBS/MIDI violations reject; warnings require explicit acceptance',()=>{
    const p=score(),s=open(p,['high','answer']);
    expect(()=>planRegionTranspose(s,29)).toThrow(/NBS/);
    expect(()=>planRegionTranspose(s,48)).toThrow(/MIDI/);
    const plan=planRegionTranspose(s,1);
    expect(()=>commitRegionTranspose(p,plan)).toThrow(/核对/);
    expect(commitRegionTranspose(p,plan,true)).toBe(true);
    expect([p.patterns[0].notes[2].midi,p.patterns[1].notes[0].midi]).toEqual([81,79]);
  });
  it('edits a voice across 20,000 dense events without touching 10,000 notes in the same clips',()=>{
    const p=score(),keys:string[]=[];
    for (const i of [0,1]) {
      Object.assign(p.regions[i],{length:1_200_000,offset:0});
      p.patterns[i].length=p.regions[i].length;
      p.patterns[i].notes=Array.from({length:10000},(_,j)=>{
        const id='key-'+i+'-'+j;
        if (j%2===0) keys.push(id);
        return note(id,j*120,j%2===0?83:65,60);
      });
    }
    const s=open(p,keys),plan=planRegionTranspose(s,-5);
    expect([s.clips,s.noteIds.size,plan.before,plan.outside]).toEqual([2,10000,10000,0]);
    expect(commitRegionTranspose(p,plan)).toBe(true);
    expect(p.patterns.slice(0,2).every(pt=>pt.notes.every((n,j)=>n.midi===(j%2===0?78:65)))).toBe(true);
  });
});
