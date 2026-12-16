import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { noteBlockMidiRange } from './instruments';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { openShapeSource, type ShapeSource } from './note-shape';
import { inspectPitchMidi, percussionKey, pitchChannel, pitchCapacityError, verifyPitchSeams } from './pitch-edit-safety';
import { validateProject } from './project';
import type { Project } from './types';

export const SCALES = {
  major: {name:'自然大调', steps:[0,2,4,5,7,9,11]},
  minor: {name:'自然小调', steps:[0,2,3,5,7,8,10]},
  harmonicMinor: {name:'和声小调', steps:[0,2,3,5,7,8,11]},
  pentatonic: {name:'大调五声', steps:[0,2,4,7,9]},
  minorPentatonic: {name:'小调五声', steps:[0,3,5,7,10]},
  dorian: {name:'多利亚', steps:[0,2,3,5,7,9,10]},
  mixolydian: {name:'混合利底亚', steps:[0,2,4,5,7,9,10]},
  blues: {name:'小调布鲁斯', steps:[0,3,5,6,7,10]},
} as const;
export interface ScaleCommand { root:number; scale:keyof typeof SCALES; tie:'up'|'down' }
export interface ScalePlan {
  source:ShapeSource; command:ScaleCommand;
  /** Raw note IDs, never transient multi-roll occurrence IDs. */
  changes:ReadonlyMap<string,number>;
  pitchRows: {midi:number; target:number; count:number}[];
  warnings:string[]; unchanged:number; drums:number;
}

/** Map each chromatic degree to the nearest member, in *absolute* semitones.
 * The tie preference is used only when both neighbors are equally near.
 * Never clamp a proposed edit silently to 0, 127 or an NBS octave. */
export function scaleOffsets(cmd:ScaleCommand):number[] {
  if (!Number.isInteger(cmd.root) || cmd.root<0 || cmd.root>11 ||
      typeof cmd.scale!=='string' || !Object.hasOwn(SCALES,cmd.scale) ||
      !['up','down'].includes(cmd.tie)) throw new Error('请选择有效主音、音阶和等距方向。');
  const allowed=new Set(SCALES[cmd.scale].steps.map(step=>(cmd.root+step)%12));
  const dir=cmd.tie==='up' ? 1 : -1;
  return Array.from({length:12},(_,pc)=>{
    if (allowed.has(pc)) return 0;
    for (let i=1;i<=6;i++) {
      if (allowed.has((pc+dir*i+12)%12)) return dir*i;
      if (allowed.has((pc-dir*i+12)%12)) return -dir*i;
    }
    throw new Error('音阶为空。');
  });
}

export function planScaleQuantize(s:ShapeSource, cmd:ScaleCommand):ScalePlan {
  if (s.ids.size>MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
  const p=s.project, offsets=scaleOffsets(cmd);
  const routes=new Map(p.tracks.map((track,i)=>[track.id,pitchChannel(track,i)]));
  const ranges=new Map(p.instruments.map(ins=>[ins.id,noteBlockMidiRange(ins.rootMidi)]));
  const rows=new Map<number,{midi:number;target:number;count:number}>();
  const changes=new Map<string,number>(), channels=new Set<number>();
  let unchanged=0,drums=0,outside=0,detuned=0,implicitDrums=false,chords=!!p.chordTrack?.length;
  for (const hit of s.selected) {
    const n=s.roll?.byId.get(hit.note.id)?.original ?? hit.note;
    if (percussionKey(hit.track,n)) { drums++;continue; }
    const target=n.midi+offsets[n.midi%12];
    if (target===n.midi) { unchanged++;continue; }
    if (target<0 || target>127) throw new Error('目标超出 MIDI 0–127；请调整音阶或等距方向。');
    if (target<21 || target>108) throw new Error('目标超出 NBS 可保存的 MIDI 21–108，不会自动折回八度。');
    const range=ranges.get(n.instrumentId ?? hit.track.instrumentId);
    if (!range) throw new Error('无法确认所选音符的实际乐器音域。');
    const channel=routes.get(hit.track.id);
    if (channel===undefined || changes.has(n.id)) throw new Error('音符来源不唯一，请重新选择。');
    if (range.min>target+n.detune/100 || range.max<target+n.detune/100) outside++;
    if (n.detune) detuned++;
    if (channel===9) implicitDrums=true;
    chords ||= !!hit.region.chords?.length;
    changes.set(n.id,target); channels.add(channel);
    const row=rows.get(n.midi);
    if (row) row.count++; else rows.set(n.midi,{midi:n.midi,target,count:1});
  }
  const warnings:string[]=[];
  if (changes.size) {
    const info=inspectPitchMidi(p,channels,routes);
    verifyPitchSeams(p,channels,n=>changes.get(n.id) ?? n.midi);
    if (outside) warnings.push(outside+' 个改动音符超出该乐器的原版音域。');
    if (detuned) warnings.push(detuned+' 个改动音符保留原微调，实际发声音高可能偏离音阶。');
    if (info.pitchBend) warnings.push('原有 MIDI 弯音不变，播放音高可能偏离音阶。');
    if (chords || info.references) warnings.push('不改调号或和弦标记。');
    if (implicitDrums) warnings.push('有普通旋律轨默认导出到 MIDI 通道 10，可能按打击乐播放。');
  }
  return {source:s,command:{...cmd},changes,warnings,unchanged,drums,
    pitchRows:[...rows.values()].sort((a,b)=>a.midi-b.midi)};
}

export function commitScaleQuantize(project:Project,plan:ScalePlan,accepted=false) {
  const p=isDraft(project)?current(project):project, old=plan.source;
  if (p!==old.project) throw new Error('工程已变化，请重新打开音高量化。');
  const source=openShapeSource(p,old.primary.id,old.ids,arrangementTrackVisibility(p,'').editable,old.roll);
  const checked=planScaleQuantize(source,plan.command);
  if (checked.changes.size!==plan.changes.size ||
      [...checked.changes].some(([id,target])=>plan.changes.get(id)!==target))
    throw new Error('量化目标已变化，请重新选择。');
  if (!checked.changes.size) return false;
  if (checked.warnings.length && !accepted) throw new Error('请先核对音域与 MIDI 提示。');
  const affected=new Set(source.selected.map(h=>h.region.patternId));
  const patterns=p.patterns.map(pt=>{
    if (!affected.has(pt.id)) return pt;
    let changed=false;
    const notes=pt.notes.map(n=>{
      const midi=checked.changes.get(n.id);
      if (midi===undefined) return n;
      changed=true;
      return {...n,midi};
    });
    return changed ? {...pt,notes} : pt;
  });
  const next={...p,patterns};
  validateProject(next);assertNoteEditBudget(next);
  project.patterns=patterns;
  return true;
}
