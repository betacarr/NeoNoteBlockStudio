import { current, isDraft } from 'immer';
import { expansionError, MAX_PROJECT_TICK } from './expansion';
import { verifyEditedAttacks } from './attack-safety';
import { MAX_ROLL_OCCURRENCES, occurrenceId, type MultiRoll } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { noteScopeSource } from './note-filter';
import { validateProject } from './project';
import { MAX_REPEAT_COPIES } from './region-repeat';
import { idAllocator } from './session/identity';
import type { Note, Project } from './types';

export interface NoteRepeatSource {
  project:Project; primaryId:string; ids:ReadonlySet<string>; editable:ReadonlySet<string>; roll?:MultiRoll; overviewCount?:number;
}
export interface NoteRepeatOptions {
  copies:number; range:'bars'|'cycle'|'ticks'; ticks?:number;
}
const safeTick=(n:number)=>Number.isSafeInteger(n) && n>=0 && n<=MAX_PROJECT_TICK;
const capacity='一次最多在卷帘中保留 25 万个音符，请缩小选区或减少份数。';

/** Translate every source by the same project-tick interval, not by a running
 * cursor. Work with the actual local note when writing back from a multi-roll. */
export function planNoteRepeat(source:NoteRepeatSource,options:NoteRepeatOptions) {
  const {project:p,ids,primaryId,editable,roll}=source, {copies,range,ticks}=options;
  if (!ids.size) throw new Error('请先在钢琴卷帘选中要重复的音符。');
  if (!Number.isInteger(copies) || copies<1 || copies>MAX_REPEAT_COPIES)
    throw new Error('新增份数必须是 1 至 '+MAX_REPEAT_COPIES+' 的整数。');
  if (ids.size*copies>MAX_ROLL_OCCURRENCES) throw new Error(capacity);
  const s=noteScopeSource(p,primaryId,ids,editable,roll,true);
  if (ids.size!==s.selected.length) throw new Error('选区含锁定、隐藏、裁剪外或失效的音符，或来自共享、循环片段。请先缩小选区、解除共享或展开循环。');
  // A temporarily focused roll cannot grow its full, hidden overview past
  // the projection limit. Count also cropped notes in a single raw pattern.
  const projected=roll?.pattern.notes.length ?? p.patterns.find(pt=>pt.id===s.primary.patternId)!.notes.length;
  if (Math.max(projected,source.overviewCount ?? 0)+ids.size*copies>MAX_ROLL_OCCURRENCES) throw new Error(capacity);
  let first=Infinity,last=0,silent=0;
  const rows=new Set<string>(),clips=new Set<string>();
  const notes=s.selected.map(hit=>{
    const {tick,region:r,track:t}=hit, occurrence=roll?.byId.get(hit.note.id);
    const note=occurrence?.original ?? hit.note;
    if (!safeTick(tick) || !safeTick(note.tick) || !safeTick(note.duration) || tick!==r.start+note.tick-r.offset)
      throw new Error('音符时间或来源已变化，请重新选择。');
    if (occurrence && (occurrence.cycle!==0 || occurrence.source.linked))
      throw new Error('不能将副本写入共享或循环片段。');
    if (note.muted || !note.velocity || r.muted) silent++;
    first=Math.min(first,tick); last=Math.max(last,tick+Math.max(1,note.duration));
    rows.add(t.id); clips.add(r.id);
    return {tick,region:r,note};
  });
  let start=first,end=last;
  if (range==='bars') {
    const bar=s.meter.at(first);
    start=bar.barStart; end=s.meter.at(last-1).barEnd;
    const until=end+copies*(end-start);
    if (!Number.isSafeInteger(bar.beatTicks*bar.numerator) ||
        (end-start)%(bar.beatTicks*bar.numerator)!==0 ||
        s.meter.segments.some(m=>m.tick>start && m.tick<until))
      throw new Error('整小节重复跨越拍号或无法等分为完整小节。请改用标尺循环或指定 tick 间距。');
  } else if (range==='cycle') {
    const c=p.cycle;
    if (!c || !safeTick(c.start) || !safeTick(c.end) || c.start>=c.end)
      throw new Error('请先在标尺上拖出有效循环范围。');
    if (first<c.start || last>c.end) throw new Error('循环范围必须完整包含所选起音与尾音。');
    start=c.start;end=c.end;
  } else if (range==='ticks') {
    if (ticks===undefined || !safeTick(ticks) || ticks<last-first)
      throw new Error('指定间距必须是整数，且至少覆盖选区的 '+(last-first)+' tick（含尾音）。');
    end=start+ticks;
  } else throw new Error('请选择有效的重复间距。');
  const step=end-start,count=notes.length*copies;
  if (step<=0 || !safeTick(end+copies*step)) throw new Error('最后一份会超出工程时间范围。');
  const lengths=new Map(p.patterns.map(pt=>[pt.id,pt.length]));
  for (const {region:r,note:n,tick} of notes) {
    if (tick+copies*step+Math.max(1,n.duration)>r.start+r.length)
      throw new Error('副本会超过原片段右边界，请先延长片段或减少份数。不会自动扩展或覆盖相邻片段。');
    if (n.tick+copies*step>=lengths.get(r.patternId)!)
      throw new Error('副本会超过原音符源的长度，请先延长音符源或减少份数。');
    if (!safeTick(n.tick+copies*step+Math.max(1,n.duration))) throw new Error('片段内音符超出工程时间范围。');
  }
  return {source,options:{...options},notes,rows,clips:clips.size,silent,step,count,start,end,
    first:first+step,last:last+copies*step};
}
export type NoteRepeatPlan=ReturnType<typeof planNoteRepeat>;

/** A single transaction across all selected patterns. Build and validate a
 * detached candidate first; a conflict in the last copy cancels the first. */
export function commitNoteRepeat(draft:Project,preview:NoteRepeatPlan) {
  const p=isDraft(draft)?current(draft):draft;
  if (p!==preview.source.project) throw new Error('工程已变化，请重新选择音符。');
  const plan=planNoteRepeat(preview.source,preview.options), fresh=idAllocator(p);
  const added=new Map<string,Note[]>(),created=new Set<string>(),last=new Set<string>();
  for (let i=1;i<=plan.options.copies;i++) {
    for (const {region:r,note:n} of plan.notes) {
      const id=fresh(),copy={...n,id,tick:n.tick+i*plan.step};
      if (n.midiSource) copy.midiSource={...n.midiSource};
      const list=added.get(r.patternId) ?? [];
      list.push(copy);added.set(r.patternId,list);created.add(id);
      if (i===plan.options.copies) last.add(plan.source.roll?occurrenceId(r,0,id):id);
    }
  }
  const candidate={...p,patterns:p.patterns.map(pt=>{
    const notes=added.get(pt.id);
    return notes ? {...pt,notes:pt.notes.concat(notes)} : pt;
  })};
  validateProject(candidate);
  const error=expansionError(candidate,true);
  if (error) throw new Error(error);
  assertNoteEditBudget(candidate);
  verifyEditedAttacks(candidate,{rows:plan.rows,first:plan.first-plan.step,operation:'repeat'},created);
  draft.patterns=candidate.patterns;
  return last;
}
