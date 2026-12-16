import { current, isDraft } from 'immer';
import { velocityTransfer, type DynamicsCommand } from './velocity-dynamics';
import { applyNoteEdit } from './note-edit';
import { attackTicks, velocityInterpolator, type VelocityAnchor } from './velocity-contour';
import { commitMultiRoll, type MultiRoll } from './multi-roll';
import type { Note, Pattern, Project, Region, Track } from './types';

export type Curve = 'linear' | 'ease-in' | 'ease-out';
export type ShapeCommand =
  | DynamicsCommand
  | { kind: 'ramp'; start: number; end: number; curve: Curve }
  | { kind: 'contour'; points: readonly VelocityAnchor[] }
  | { kind: 'trim'; gap: number; following: 'roll' | 'selected' };

interface Hit {
  note: Note; tick: number; region: Region; track: Track; selected: boolean;
}
export interface ShapeSource {
  project: Project; ids: ReadonlySet<string>; primary: Region; pattern: Pattern; roll?: MultiRoll;
  timeline: Hit[]; selected: Hit[]; clipCount: number; silent: number;
}
export type RampPoint = { tick:number; beforeLow:number; beforeHigh:number; afterLow:number; afterHigh:number };
export interface ShapePlan {
  source: ShapeSource; command: ShapeCommand; changes: ReadonlyMap<string, number>;
  points: RampPoint[]; clamped: number; unisons: number; tight: number; drum: number; tails: number;
  examples: {tick:number; midi:number; oldEnd:number; newEnd:number}[];
}

/** The order of selection, source note order and local clip offsets are immaterial.
 * Resolve once into arrangement time; never apply a time-specific transform to a
 * shared source (including an alias outside the visible roll). */
export function openShapeSource(project: Project, primaryId: string, ids: ReadonlySet<string>,
    visible: ReadonlySet<string>, roll?: MultiRoll): ShapeSource {
  if (!ids.size) throw new Error('请先在钢琴卷帘中选择音符。');
  if (roll?.problem) throw new Error(roll.problem);
  const primary = project.regions.find(r => r.id === primaryId);
  const pattern = project.patterns.find(p => p.id === primary?.patternId);
  const track = project.tracks.find(t => t.id === primary?.trackId);
  if (!primary || !track || !pattern || roll && roll.primary.region !== primary) throw new Error('片段已变化，请重新选择。');
  const owners = new Map<string, number>();
  for (const r of project.regions) owners.set(r.patternId, (owners.get(r.patternId) ?? 0) + 1);
  const timeline: Hit[] = [], clips = new Set<string>();
  let silent = 0, found = 0;
  for (const note of (roll?.pattern ?? pattern).notes) {
    const occurrence = roll?.byId.get(note.id);
    if (roll && !occurrence) throw new Error('卷帘音符来源已变化，请重新打开。');
    const r = occurrence?.source.region ?? primary, owner = occurrence?.source.track ?? track;
    const selected = ids.has(note.id), tick = roll ? note.tick : r.start + (note.tick - r.offset);
    const inside = tick >= r.start && tick < r.start + r.length;
    if (selected) {
      if (!visible.has(owner.id) || occurrence?.source.locked || owner.locked || owner.kind === 'audio')
        throw new Error('选区包含隐藏或锁定轨道，请先展开或解锁。');
      if (r.loop || owners.get(r.patternId) !== 1)
        throw new Error('选区含循环或共享音符源，请使用独立副本，避免改动其它位置。');
      if (!inside) throw new Error('选区包含裁剪区外的音符，请仅选择片段内的音符。');
      found++; clips.add(r.id);
      if (note.velocity === 0) silent++;
    }
    if (inside && visible.has(owner.id) && note.velocity > 0) timeline.push({note,tick,region:r,track:owner,selected});
  }
  if (found !== ids.size) throw new Error('音符选区已变化，请重新选择。');
  timeline.sort((a,b) => a.tick - b.tick);
  return { project, primary, pattern, ids:new Set(ids), roll, timeline,
    selected:timeline.filter(hit=>hit.selected), clipCount:clips.size, silent };
}

function curveAt(curve:Curve, fraction:number) {
  if (curve === 'linear') return fraction;
  if (curve === 'ease-in') return fraction ** 2;
  if (curve === 'ease-out') return 1 - (1-fraction) ** 2;
  throw new Error('请选择有效渐变曲线。');
}

/** A relative envelope over absolute ticks. All attacks at a tick receive the
 * same bounded offset, so an arranged backing part never flattens into the lead.
 * Keep zero-velocity material silent and sounding notes representable in MIDI. */
export function planNoteShape(source: ShapeSource, command: ShapeCommand): ShapePlan {
  const changes = new Map<string,number>();
  const plan: ShapePlan = { source, command, changes, points:[], examples:[],
    clamped:0, unisons:0, tight:0, drum:0, tails:0 };
  if (command.kind === 'dynamics') {
    const transfer=velocityTransfer(command);
    if (!source.selected.length) throw new Error('选区没有力度大于零的音符。');
    for (const {note} of source.selected) {
      const {value,limited}=transfer(note.velocity);
      if (limited) plan.clamped++;
      if (Math.abs(value-note.velocity)>1e-12) changes.set(note.id,value);
    }
    return plan;
  }
  if (command.kind === 'ramp' || command.kind === 'contour') {
    const hits = source.selected, first = hits[0]?.tick, last = hits.at(-1)?.tick;
    if (first === undefined || last === undefined || last <= first) throw new Error('力度渐变需要至少两个不同的有效起音位置。');
    let deltaAt:(tick:number)=>number;
    if (command.kind==='contour') deltaAt=velocityInterpolator(attackTicks(hits),command.points);
    else {
      const {start,end,curve} = command;
      if (![start,end].every(v => Number.isFinite(v) && Math.abs(v) <= 1))
        throw new Error('首尾增减量须在 −100 到 +100 个百分点之间。');
      deltaAt=tick=>{
        const fraction=curveAt(curve,(tick-first)/(last-first));
        return (1-fraction)*start+fraction*end;
      };
    }
    let a = 0;
    while (a < hits.length) {
      const tick = hits[a].tick;
      let b = a, low = 1, high = 0;
      while (b < hits.length && hits[b].tick === tick) {
        low = Math.min(low,hits[b].note.velocity); high = Math.max(high,hits[b].note.velocity); b++;
      }
      const requested = deltaAt(tick);
      const delta = Math.min(1-high, Math.max(Math.min(low,1/127)-low,requested));
      if (Math.abs(delta-requested)>1e-12) plan.clamped++;
      plan.points.push({tick,beforeLow:low,beforeHigh:high,afterLow:low+delta,afterHigh:high+delta});
      if (Math.abs(delta)>1e-12) for (let i=a;i<b;i++) {
        const {note} = hits[i];
        changes.set(note.id,Math.min(1,Math.max(Math.min(note.velocity,1/127),note.velocity+delta)));
      }
      a = b;
    }
    return plan;
  }

  const {gap,following} = command;
  // An archived note-off can carry a later source order than the following
  // note-on. Always leave at least one tick instead of reordering MIDI metadata.
  if (command.kind !== 'trim' || !Number.isInteger(gap) || gap < 1 || gap > source.project.ppq ||
      !['roll','selected'].includes(following)) throw new Error('间隔须为 1 tick 到一拍之间的整数。');
  const next = new Map<string, number>();
  let stop = source.timeline.length;
  while (stop > 0) {
    const tick = source.timeline[stop-1].tick;
    const lanes = new Map<string, { hit:Hit; count:number; selected:number }>();
    while (stop>0 && source.timeline[stop-1].tick===tick) {
      const hit=source.timeline[--stop], {note,track}=hit;
      if (track.drumPresetId) { if (hit.selected) plan.drum++; continue; }
      const key=JSON.stringify([track.id,note.midi,note.instrumentId ?? track.instrumentId,note.detune]);
      const lane=lanes.get(key) ?? {hit,count:0,selected:0};
      lane.count++; if (hit.selected) lane.selected++;
      lanes.set(key,lane);
    }
    for (const [key,{hit,count,selected}] of lanes) {
      if (!selected && following==='selected') continue;
      const boundary=next.get(key);
      next.set(key,tick);
      if (!selected) continue;
      if (count>1) { plan.unisons++; continue; }
      const {note,region}=hit;
      if (boundary===undefined || tick+note.duration <= boundary) continue;
      if (boundary-tick<=gap) {plan.tight++;continue;}
      const end=boundary-gap;
      changes.set(note.id,end-tick);
      if (tick + note.duration > region.start+region.length) plan.tails++;
      if (plan.examples.length<4) plan.examples.push({tick,midi:note.midi,oldEnd:tick+note.duration,newEnd:end});
    }
  }
  plan.examples.reverse();
  return plan;
}

/** All pattern writes occur within the caller's single history transaction. */
export function commitNoteShape(project:Project, plan:ShapePlan) {
  const s=plan.source;
  if ((isDraft(project)?current(project):project)!==s.project) throw new Error('工程已变化，请重新选择音符。');
  if (!plan.changes.size) return false;
  let count=0;
  const notes=(s.roll?.pattern ?? s.pattern).notes.map(note=>{
    const value=plan.changes.get(note.id);
    if (value===undefined) return note;
    if (!s.ids.has(note.id) || !Number.isFinite(value) || note.velocity<=0) throw new Error('无效音符或目标已变化。');
    count++;
    if (plan.command.kind==='ramp' || plan.command.kind==='contour' || plan.command.kind==='dynamics') {
      if (value <= 0 || value > 1) throw new Error('力度超出范围。');
      return {...note,velocity:value};
    }
    if (!Number.isInteger(value) || value<1 || value>=note.duration) throw new Error('时值超出修剪范围。');
    return {...note,duration:value};
  });
  if (count!==plan.changes.size) throw new Error('选中音符已变化。');
  if (s.roll) commitMultiRoll(project,s.roll,notes,s.ids);
  else applyNoteEdit(project,{patternId:s.pattern.id,regionId:s.primary.id,trackId:s.primary.trackId},notes);
  return true;
}
