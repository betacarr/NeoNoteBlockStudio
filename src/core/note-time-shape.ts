import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { verifyEditedAttacks } from './attack-safety';
import { MAX_PROJECT_TICK, expansionError } from './expansion';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { openShapeSource, type ShapeSource } from './note-shape';
import { validateProject } from './project';
import { createTempoMap } from './time';
import type { Project } from './types';

export type EventTimingCommand={kind:'events';offset:number;gate:'offset'|'set';ticks:number};
export type TimeCommand=
  | EventTimingCommand
  | {kind:'stretch';permille:number;holdLength:boolean}
  | {kind:'reverse';mirror:'starts'|'spans'};
interface TimeValue { tick:number;duration:number }
interface Row { name:string;midi:number;before:number;after:number;oldLength:number;newLength:number }
export interface TimeShapePlan {
  source:ShapeSource;command:TimeCommand;changes:ReadonlyMap<string,TimeValue>;timeRows:Row[];
  first:number;newFirst:number;oldEnd:number;end:number;oldSeconds:number;seconds:number;
  muted:number;rounded:number;off8:number;off12:number;warnings:string[];
}
const safe=(n:number)=>Number.isSafeInteger(n) && n>=0 && n<=MAX_PROJECT_TICK;

/** The origin is the first selected attack in arrangement time, not each
 * pattern's local zero. Scale both note edges around this common point so a
 * shared boundary cannot drift by rounding each duration independently. */
function calculate(source:ShapeSource,command:TimeCommand) {
  if (command.kind==='events') {
    if (!safe(Math.abs(command.offset)) || !safe(Math.abs(command.ticks)) ||
        command.gate!=='offset' && command.gate!=='set' || command.gate==='set' && command.ticks<1)
      throw new Error('请填写整数 tick。统一设置的时值须大于零。');
    if (source.silent || source.selected.length!==source.ids.size)
      throw new Error('所选事件含零力度或不可编辑的起音，请先从选区中移除。');
  } else if (command.kind==='reverse') {
    if (command.mirror!=='starts' && command.mirror!=='spans') throw new Error('请选择反转方式。');
  } else if (command.kind!=='stretch' || !Number.isInteger(command.permille) || command.permille<250 ||
      command.permille>4000 || typeof command.holdLength!=='boolean')
    throw new Error('时长比例须为 25% 至 400%，最多一位小数。');
  const p=source.project,hits=source.selected,first=hits[0]?.tick;
  if (first===undefined) throw new Error('选区没有力度大于零的音符。');
  if (hits.length>MAX_ROLL_OCCURRENCES) throw new Error('一次最多处理 25 万个音符。');
  const lengths=new Map(p.patterns.map(pt=>[pt.id,pt.length]));
  const rows=new Set<string>(),targets=new Set<string>(),seen=new Set<string>();
  const changes=new Map<string,TimeValue>(),timeRows:Row[]=[],warnings:string[]=[];
  const mapped=new Map<number,number>(),fractional=new Set<number>();
  const newFirst=first+(command.kind==='events'?command.offset:0);
  const earliest=Math.min(newFirst,first);
  let oldEnd=first,end=newFirst,muted=0,off8=0,off12=0,delay=false,kit=false;
  const spans=command.kind==='reverse' && command.mirror==='spans';
  const right=spans ? hits.reduce((max,h)=>Math.max(max,h.tick+h.note.duration),first) : hits[hits.length-1].tick;
  const split=new Set<number>(),merged=new Set<number>(),forward=new Map<number,number>();
  const factor=command.kind==='stretch'?command.permille:1000;
  function scale(tick:number) {
    const product=(tick-first)*factor;
    if (!safe(tick) || product<0 || !Number.isSafeInteger(product+500)) throw new Error('变换超出工程时间范围。');
    if (product%1000) fractional.add(tick);
    return first+Math.floor((product+500)/1000);
  }
  for (const hit of hits) {
    const {track,region:r,tick:at}=hit,occ=source.roll?.byId.get(hit.note.id),n=occ?.original??hit.note;
    if (!safe(at) || !safe(n.tick) || !safe(n.duration) || at!==r.start+n.tick-r.offset || seen.has(n.id) ||
        occ && (occ.cycle!==0 || occ.source.linked)) throw new Error('选中音符的来源或时间不明确，请重新选择。');
    seen.add(n.id);
    // Attack reflection leaves chords together, whereas reflecting whole
    // intervals makes equal releases arrive together. Neither reverses audio.
    const after=command.kind==='events' ? at+command.offset :
      command.kind==='reverse' ? first+right-at-(spans?n.duration:0) : scale(at);
    const release=command.kind==='events' ? after+(command.gate==='set'?command.ticks:n.duration+command.ticks) :
      command.kind==='reverse' || command.holdLength ? after+n.duration : scale(at+n.duration);
    const duration=release-after,local=n.tick+after-at;
    if (command.kind==='events' && (duration<0 || !duration && n.duration))
      throw new Error('调整后有音符时值不再为正，请减小缩短量。');
    if (n.duration>0 && duration<1) throw new Error('缩放会让正时值归零，请增大比例。');
    if (mapped.has(after) && mapped.get(after)!==at) {
      if (spans) merged.add(after);
      else throw new Error('缩放后不同起音会挤在同一 tick，请增大比例。');
    }
    if (spans) {
      if (forward.has(at) && forward.get(at)!==after) split.add(at);
      forward.set(at,after);
    }
    mapped.set(after,at);
    oldEnd=Math.max(oldEnd,at+n.duration);end=Math.max(end,release);
    if (after===at && duration===n.duration) continue;
    const limit=lengths.get(r.patternId);
    if (limit===undefined || !safe(after) || !safe(release) || !safe(local) || !safe(local+duration) ||
        at+n.duration>r.start+r.length || n.tick+n.duration>limit ||
        after<r.start || after>=r.start+r.length || release>r.start+r.length || local>=limit || local+duration>limit)
      throw new Error('「'+track.name+'」中的起音或收音将越过片段或音符源边界。请先调整片段，或只选片段内部的音符。');
    changes.set(n.id,{tick:local,duration});targets.add(r.patternId);rows.add(track.id);
    if (r.muted || n.muted || track.muted) muted++;
    if (after!==at && after*8%p.ppq) off8++;
    if (after!==at && after*12%p.ppq) off12++;
    kit ||= !!track.drumPresetId;delay ||= !!track.delay?.enabled;
    if (timeRows.length<4) timeRows.push({name:track.name,midi:n.midi,before:at,after,oldLength:n.duration,newLength:duration});
  }
  const timing=createTempoMap(p),until=Math.max(oldEnd,end);
  let candidate=p;
  if (changes.size) {
    if (split.size || merged.size)
      warnings.push('按完整时值反转将拆开 '+split.size+' 处同时起音，并产生 '+merged.size+' 处新的同时起音。');
    if (timing.events.some(e=>e.tick>earliest && e.tick<until) || p.timeSignatures.some(e=>e.tick>earliest && e.tick<until))
      warnings.push(command.kind==='events' ? '选区跨越变速或拍号；各个起音移动相同 tick，移动的秒数可能不同。' :
        command.kind==='reverse'?'保留原变速与拍号位置，反转按 tick 而非秒数对称。':
        '选区跨越变速或拍号位置；按 tick 计算，秒数或小节数不一定同比变化。');
    if (kit) warnings.push('鼓组只改变触发键，映射的子音偏移与时值不缩放。');
    if (delay) warnings.push('保留 Delay 参数，回声跟随新起音和时值重新生成。');
    candidate={...p,patterns:p.patterns.map(pt=>targets.has(pt.id) ? {...pt,notes:pt.notes.map(n=>{
      const next=changes.get(n.id);return next?{...n,...next}:n;
    })}:pt)};
    validateProject(candidate);
    const issue=expansionError(candidate,true);
    if (issue) throw new Error(issue);
    assertNoteEditBudget(candidate);
    verifyEditedAttacks(candidate,{rows,first:earliest,operation:'retime'},new Set(changes.keys()));
  }
  const plan:TimeShapePlan={source,command:{...command},changes,timeRows,first,newFirst,oldEnd,end,
    oldSeconds:timing.seconds(oldEnd)-timing.seconds(first),seconds:timing.seconds(end)-timing.seconds(newFirst),
    rounded:fractional.size,muted,off8,off12,warnings};
  return {plan,candidate};
}
export function planTimeShape(source:ShapeSource,command:TimeCommand) {
  return calculate(source,command).plan;
}
export function commitTimeShape(project:Project,preview:TimeShapePlan,accepted=false) {
  const p=isDraft(project)?current(project):project,s=preview.source;
  if (p!==s.project) throw new Error('工程已变化，请重新选择。');
  const source=openShapeSource(p,s.primary.id,s.ids,arrangementTrackVisibility(p).editable,s.roll);
  const {plan,candidate}=calculate(source,preview.command);
  if (plan.changes.size!==preview.changes.size || [...plan.changes].some(([id,v])=>{
    const shown=preview.changes.get(id);return shown?.tick!==v.tick || shown.duration!==v.duration;
  })) throw new Error('预览与当前时间目标不一致，请重新选择。');
  if (plan.warnings.length && !accepted) throw new Error('请先核对时间变换提示。');
  if (!plan.changes.size) return false;
  project.patterns=candidate.patterns;
  return true;
}
