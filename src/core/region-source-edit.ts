import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { expansionError, loopNoteCycles, MAX_PROJECT_TICK } from './expansion';
import { assertNoteEditBudget } from './note-edit';
import { exportArchivedMidi } from './midi-export';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { uid, validateProject } from './project';
import type { Note, Pattern, Project, Region } from './types';

export type RegionSourceMode='unlink'|'expand';
interface SourceTarget {
  region:Region; pattern:Pattern; trackName:string; clone:boolean;
  starts:number; added:number; tails:number; hidden:number;
}
export interface RegionSourcePlan {
  project:Project; ids:ReadonlySet<string>; mode:RegionSourceMode; filter:string;
  targets:SourceTarget[]; untouched:number; added:number; starts:number;
  tails:number; hidden:number; newPatterns:number; unchangedAliases:number;
}
const tooMany='一次展开或复制最多 25 万个音符及事件，请减少选中的片段。';

function countRange(r:Region, p:Pattern) {
  const end=r.offset+r.length;
  if (end>MAX_PROJECT_TICK) throw new Error('片段偏移加长度超过工程时间上限，无法保留原坐标。');
  let starts=0,added=0,hidden=0,tails=0;
  for (const n of p.notes) {
    const {first,last}=loopNoteCycles(n.tick,p.length,r.offset,r.length);
    if (n.tick<r.offset || n.tick>=end) hidden++;
    if (last<first) continue;
    starts+=last-first+1;
    added+=Math.max(0,last-Math.max(1,first)+1);
    if (added>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
    const firstTail=Math.max(first,Math.floor((end-n.duration-n.tick)/p.length)+1);
    tails+=Math.max(0,last-firstTail+1);
  }
  return {starts,added,tails,hidden};
}

/** Two deliberately separate gestures. Unlink clones the *whole* source,
 * including trimmed-away notes. Expand writes repetitions within the selected
 * window, and also unlinks it where necessary. A selected shared source never
 * writes through to its unselected (even hidden or locked) aliases. */
export function planRegionSourceEdit(p:Project, ids:ReadonlySet<string>, mode:RegionSourceMode, filter=''):RegionSourcePlan {
  if (!['unlink','expand'].includes(mode)) throw new Error('片段源操作无效。');
  if (!ids.size) throw new Error('请先在编曲区选择 MIDI 片段。');
  const editable=arrangementTrackVisibility(p,filter).editable;
  const tracks=new Map(p.tracks.map(t=>[t.id,t])), patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  const refs=new Map<string,number>(), selected:Region[]=[];
  for (const r of p.regions) {
    refs.set(r.patternId,(refs.get(r.patternId) ?? 0)+1);
    if (!ids.has(r.id)) continue;
    if (!editable.has(r.trackId) || tracks.get(r.trackId)?.kind==='audio')
      throw new Error('选区含锁定、隐藏、折叠或音频轨道，请先缩小选区。');
    if (!patterns.has(r.patternId)) throw new Error('片段来源已失效。');
    selected.push(r);
  }
  if (selected.length!==ids.size) throw new Error('片段选区已变化，请重新选择。');
  const targets:SourceTarget[]=[], counts=new Map<string,number>(), checked=new Set<string>();
  for (const r of selected) {
    if (mode==='unlink' ? refs.get(r.patternId)===1 : !r.loop) continue;
    const t=tracks.get(r.trackId)!, pattern=patterns.get(r.patternId)!;
    if (mode==='expand' && (t.sourceMidiTrack!==undefined || pattern.midiEvents?.length || !checked.has(pattern.id) && pattern.notes.some(n=>n.midiSource)))
      throw new Error('所选循环带有 MIDI 原始路由或控制消息，无法保证展开后的事件顺序，未修改工程。');
    checked.add(pattern.id);
    counts.set(pattern.id,(counts.get(pattern.id) ?? 0)+1);
    targets.push({region:r,pattern,trackName:t.name,clone:true,starts:0,added:0,tails:0,hidden:0});
  }
  if (!targets.length) throw new Error(mode==='unlink' ? '选中的片段已是独立音符源。若要分别修改各遍，请用「展开片段循环」。' : '所选片段均未启用片段循环。此操作不处理标尺上的局部循环。');
  const kept=new Set<string>();
  let added=0,starts=0,tails=0,hidden=0,newPatterns=0,unchangedAliases=0,work=0;
  for (const [id,count] of counts) unchangedAliases+=refs.get(id)!-count;
  for (const target of targets) {
    const {region:r,pattern}=target;
    // Reuse one source only when every old owner is a target. No orphaned
    // patterns, no replacement of another clip's original source.
    if (counts.get(pattern.id)===refs.get(pattern.id) && !kept.has(pattern.id)) {
      target.clone=false;kept.add(pattern.id);
    }
    if (target.clone) newPatterns++;
    work+=pattern.notes.length+(pattern.midiEvents?.length ?? 0);
    if (work>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
    if (mode==='expand') {
      Object.assign(target,countRange(r,pattern));
      added+=target.added; starts+=target.starts; tails+=target.tails; hidden+=target.hidden;
      work+=target.added;
      if (work>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
    }
  }
  if (p.patterns.length+newPatterns>100000) throw new Error('独立音符源数量将超过工程上限。');
  return {project:p,ids,mode,filter,targets,untouched:ids.size-targets.length,added,starts,tails,hidden,newPatterns,unchangedAliases};
}

function materialize(t:SourceTarget,mode:RegionSourceMode) {
  const {region:r,pattern,clone}=t;
  const source:Pattern=clone ? {...pattern,id:uid(),
    notes:pattern.notes.map(n=>({...structuredClone(n),id:uid()})),
    ...(pattern.midiEvents ? {midiEvents:pattern.midiEvents.map(e=>({...structuredClone(e),id:uid()}))} : {})} : pattern;
  if (mode!=='expand') return source;
  const repeats:{cycle:number;note:Note}[]=[];
  for (const n of pattern.notes) {
    const {first,last}=loopNoteCycles(n.tick,pattern.length,r.offset,r.length);
    for (let cycle=Math.max(first,1);cycle<=last;cycle++) {
      const tick=n.tick+cycle*pattern.length;
      if (!Number.isSafeInteger(tick) || tick<r.offset || tick>=r.offset+r.length)
        throw new Error('展开结果越过片段边界，未写入工程。');
      repeats.push({cycle,note:{...structuredClone(n),id:uid(),tick}});
    }
  }
  if (repeats.length!==t.added) throw new Error('循环次数与预览不符，未写入工程。');
  // Flattening ties use region → cycle → original-note order. Keep it stable.
  repeats.sort((a,b)=>a.cycle-b.cycle);
  return {...source,length:Math.max(pattern.length,r.offset+r.length),notes:[...source.notes,...repeats.map(n=>n.note)]};
}

/** Include *every* clip on the affected rows, e.g. an overlapping unselected
 * clip. Comparing only note counts is unsafe: expanding changes the implicit
 * source occurrence used to sort coincident note-offs. Ask the existing SMF
 * writer for a bounded, in-memory proof using the actual notes/triggers.
 * No controller streams are reconstructed and no files are written. */
function proof(p:Project, affected:ReadonlySet<string>) {
  const tracks=p.tracks.flatMap((t,i)=>affected.has(t.id) ?
    [{...t,midiChannel:t.midiChannel ?? i%16,drumPresetId:undefined}] : []);
  const regions=p.regions.filter(r=>affected.has(r.trackId));
  // Current SMF writer visits all regions for each output row. Bound that
  // cost even for large projects consisting entirely of empty aliases.
  if (tracks.length*regions.length>12000000)
    throw new Error('来源轨道与片段组合太多，无法安全核对，请每次只处理部分轨道。');
  const needed=new Set(regions.map(r=>r.patternId)), patterns=p.patterns.filter(pt=>needed.has(pt.id));
  const byId=new Map(patterns.map(pt=>[pt.id,pt]));
  if (patterns.some(pt=>pt.midiEvents?.length || pt.notes.some(n=>n.midiSource)))
    throw new Error('同一输出轨上还有原始 MIDI 消息，无法保证同刻事件次序，未修改工程。');
  let starts=0,visits=0;
  for (const r of regions) {
    const pt=byId.get(r.patternId)!;
    visits+=pt.notes.length;
    if (visits>MAX_ROLL_OCCURRENCES*2) throw new Error('来源轨道太大，无法在安全范围内核对全部输出。');
    for (const n of pt.notes) {
      if (r.loop) {
        const {first,last}=loopNoteCycles(n.tick,pt.length,r.offset,r.length);
        starts+=Math.max(0,last-first+1);
      } else if (n.tick>=r.offset && n.tick<r.offset+r.length) starts++;
      if (starts>MAX_ROLL_OCCURRENCES) throw new Error('来源轨道展开后超过 25 万次起音，无法安全校验。');
    }
  }
  // Other tracks, global metadata, audio and samples are unaffected. A mapped
  // drum row is checked as its original triggers, before preset expansion.
  const lane:Project={...p,tracks,regions,patterns,midi:undefined,provenance:undefined,assets:[],
    markers:[],sections:[],tempos:[{tick:0,bpm:120}],timeSignatures:[]};
  return exportArchivedMidi(lane).bytes;
}

/** Shared proof for edits that rebase local note ticks without shifting the
 * sounding performance. Caller must also guard against archived MIDI routes. */
export function assertStableRegionMidi(original:Project, candidate:Project, tracks:ReadonlySet<string>) {
  const before=proof(original,tracks), after=proof(candidate,tracks);
  if (before.length!==after.length || before.some((v,i)=>v!==after[i]))
    throw new Error('操作会改变音符或同刻 MIDI 事件的先后次序，已取消整笔操作。');
}

export function commitRegionSourceEdit(draft:Project, preview:RegionSourcePlan) {
  const p=isDraft(draft) ? current(draft) : draft;
  if (p!==preview.project) throw new Error('工程已变化，请重新选择片段。');
  const plan=planRegionSourceEdit(p,preview.ids,preview.mode,preview.filter);
  const replacements=new Map<string,Region>(), updated=new Map<string,Pattern>(), appended:Pattern[]=[];
  for (const t of plan.targets) {
    if (!t.clone && plan.mode==='unlink') continue;
    const source=materialize(t,plan.mode);
    if (t.clone) appended.push(source); else updated.set(source.id,source);
    replacements.set(t.region.id,{...t.region,patternId:source.id,loop:plan.mode==='expand'?false:t.region.loop});
  }
  const candidate:Project={...p,
    regions:p.regions.map(r=>replacements.get(r.id) ?? r),
    patterns:[...p.patterns.map(pattern=>updated.get(pattern.id) ?? pattern),...appended]};
  validateProject(candidate);
  const error=expansionError(candidate,true);
  if (error) throw new Error(error);
  assertNoteEditBudget(candidate);
  if (plan.mode==='expand') {
    const tracks=new Set(plan.targets.map(t=>t.region.trackId));
    assertStableRegionMidi(p,candidate,tracks);
  }
  draft.patterns=candidate.patterns;
  draft.regions=candidate.regions;
  return plan.targets.map(t=>t.region.id);
}
