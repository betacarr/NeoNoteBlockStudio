import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { openShapeSource, type ShapeSource } from './note-shape';
import { validateProject } from './project';
import { strumLane, verifyStrum } from './strum-safety';
import type { Project } from './types';

export interface StrumCommand {
  direction:'up'|'down'|'alternate';
  spacing:8|12|'ticks'; ticks:number;
  holdEnd:boolean; includePairs:boolean;
}
export interface StrumPlan {
  source:ShapeSource; command:StrumCommand;
  changes:ReadonlyMap<string,number>;
  examples:{tick:number; name:string; notes:{pitch:number;offset:number}[]}[];
  strokes:number; solos:number; drums:number; doubles:number; maxDelay:number;
  collisions8:number; collisions12:number; implicitDrums:boolean;
}
const percussion=new Set(['snare','hat','basedrum']);
const cell=(tick:number,grid:number,ppq:number)=>Math.floor(tick*grid/ppq);

/** Round each string from the *original* attack, not from the last rounded
 * interval. Clamp into the intended NBS floor cell for non-divisible PPQ.
 * Project coordinates ≤ 2e12 allow exact integer products through grid 12. */
function delayOf(start:number,rank:number,ppq:number,cmd:StrumCommand) {
  const grid=cmd.spacing;
  if (grid==='ticks') return rank*cmd.ticks;
  const target=cell(start,grid,ppq)+rank;
  const first=Math.ceil(target*ppq/grid), last=Math.ceil((target+1)*ppq/grid)-1;
  if (first>last) throw new Error('工程分辨率不足以连续分弦，请改用 tick 间隔。');
  return Math.min(last,Math.max(first,start+Math.round(rank*ppq/grid)))-start;
}

/** A selected chord belongs to one clip and timbre. Simultaneous clips on
 * the same track share direction but not notes. Singles (often palm mutes)
 * neither move nor advance the alternating phase. No pitch is invented. */
export function planStrum(s:ShapeSource,cmd:StrumCommand):StrumPlan {
  const ppq=s.project.ppq;
  if (!['up','down','alternate'].includes(cmd.direction) || ![8,12,'ticks'].includes(cmd.spacing) ||
      typeof cmd.holdEnd!=='boolean' || typeof cmd.includePairs!=='boolean')
    throw new Error('请选择有效的扫弦方向和间隔。');
  if (cmd.spacing==='ticks' && (!Number.isInteger(cmd.ticks) || cmd.ticks<1 || cmd.ticks>ppq))
    throw new Error('分弦间隔须为 1 tick 到一拍之间的整数。');
  if (s.selected.length>MAX_ROLL_OCCURRENCES) throw new Error('请分段选择音符。');
  const changes=new Map<string,number>(), channels=new Set<number>();
  const plan:StrumPlan={source:s,command:{...cmd},changes,examples:[],strokes:0,solos:0,drums:0,doubles:0,
    maxDelay:0,collisions8:0,collisions12:0,implicitDrums:false};
  const route=new Map(s.project.tracks.map((t,i)=>[t.id,t.midiChannel ?? i%16]));
  const groups=new Map<string,typeof s.selected>(), phases=new Map<string,{tick:number;reverse:boolean}>();
  for (const hit of s.selected) {
    const {track:t,note:n,region:r,tick}=hit, instrument=n.instrumentId ?? t.instrumentId;
    if (t.drumPresetId || t.midiChannel===9 || percussion.has(instrument)) {plan.drums++; continue;}
    const key=JSON.stringify([r.id,instrument,tick]);
    let group=groups.get(key);
    if (!group) {group=[];groups.set(key,group);}
    group.push(hit);
  }
  for (const hits of groups.values()) {
    const {track:t,tick,note}=hits[0], lane=strumLane(t,note);
    const pitches=[...new Set(hits.map(h=>h.note.midi))].sort((a,b)=>a-b);
    if (pitches.length<(cmd.includePairs?2:3)) {plan.solos+=hits.length;continue;}
    if (!Number.isSafeInteger(tick)) throw new Error('片段起音不是整数，请先量化。');
    const channel=route.get(t.id)!;
    channels.add(channel);
    if (channel===9) plan.implicitDrums=true;
    const prior=phases.get(lane);
    const reverse=cmd.direction==='down' || cmd.direction==='alternate' && !!prior && (prior.tick===tick?prior.reverse:!prior.reverse);
    phases.set(lane,{tick,reverse});
    if (reverse) pitches.reverse();
    const offsets=new Map<number,number>();
    let last=tick;
    for (const [rank,pitch] of pitches.entries()) {
      const offset=delayOf(tick,rank,ppq,cmd), next=tick+offset;
      if (rank && cell(next,8,ppq)===cell(last,8,ppq)) plan.collisions8++;
      if (rank && cell(next,12,ppq)===cell(last,12,ppq)) plan.collisions12++;
      offsets.set(pitch,offset);
      plan.maxDelay=Math.max(plan.maxDelay,offset);
      last=next;
    }
    for (const hit of hits) {
      const raw=s.roll?.byId.get(hit.note.id)?.original ?? hit.note, delay=offsets.get(raw.midi)!;
      if (delay) changes.set(raw.id,delay);
    }
    if (plan.examples.length<6)
      plan.examples.push({name:t.name,tick,notes:pitches.map(pitch=>({pitch,offset:offsets.get(pitch)!}))});
    plan.doubles+=hits.length-pitches.length;
    plan.strokes++;
  }
  if (changes.size) verifyStrum(s.project,changes,channels,cmd.holdEnd);
  return plan;
}

/** Write only selected source notes. Never resize the arrangement, overwrite
 * notes outside a crop, or persist synthetic roll IDs. One history action. */
export function commitStrum(project:Project,plan:StrumPlan) {
  const p=isDraft(project)?current(project):project, old=plan.source;
  if (p!==old.project) throw new Error('工程已变化，请重新打开音符整形。');
  const src=openShapeSource(p,old.primary.id,old.ids,arrangementTrackVisibility(p,'').editable,old.roll);
  const checked=planStrum(src,plan.command);
  if (checked.changes.size!==plan.changes.size || [...checked.changes].some(([id,delta])=>plan.changes.get(id)!==delta))
    throw new Error('扫弦目标已变化，请重新选择音符。');
  if (!checked.changes.size) return false;
  const targets=new Set(src.selected.map(h=>h.region.patternId));
  const patterns=p.patterns.map(pt=>{
    if (!targets.has(pt.id)) return pt;
    let changed=false;
    const notes=pt.notes.map(n=>{
      const delay=checked.changes.get(n.id);
      if (!delay) return n;
      changed=true;
      return {...n,tick:n.tick+delay,duration:checked.command.holdEnd?n.duration-delay:n.duration};
    });
    return changed ? {...pt,notes}:pt;
  });
  const next={...p,patterns};
  validateProject(next);
  assertNoteEditBudget(next);
  project.patterns=patterns;
  return true;
}
