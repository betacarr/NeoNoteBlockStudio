import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { midiRegionChords, type ChordRange } from './chord-track';
import { expansionError, loopNoteCycles, MAX_PROJECT_TICK } from './expansion';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { validateProject } from './project';
import { assertStableRegionMidi } from './region-source-edit';
import { idAllocator } from './session/identity';
import type { Note, Pattern, Project, Region } from './types';

interface JoinedRow {
  trackName:string; parts:Region[]; first:Region; end:number; endExclusive?:boolean;
  starts:number; gap:number; overlaps:number; chords?:ChordRange[];
}

export interface RegionJoinPlan {
  project:Project; ids:ReadonlySet<string>; filter:string; rows:JoinedRow[];
  used:number; remaining:number; loops:number; shared:number; gap:number;
  overlaps:number; starts:number; tails:number; outside:number; outsideChords:number;
  discard:Set<string>; needsConfirmation:boolean;
}

const tooMany='一次合并最多处理 25 万个音符及和弦，请减少选中的片段。';
const sourceIssue='来源轨含原始 MIDI 路由或控制消息，不能保证重排次序，未修改任何片段。';

/** Source-order note traversal matters for unisons. Offset is relative to
 * the original pattern; ties use region order, then cycle, then note order. */
function occurrences(r:Region,p:Pattern,n:Note) {
  if (r.loop) return loopNoteCycles(n.tick,p.length,r.offset,r.length);
  const local=n.tick-r.offset;
  return {first:0,last:local>=0 && local<r.length ? 0 : -1};
}

function joinChords(parts:Region[], start:number) {
  if (!parts.some(r=>r.chords)) return;
  const visible=parts.flatMap(r=>(midiRegionChords(r) ?? []).map(c=>({
    name:c.name,start:r.start-start+c.start,end:r.start-start+c.end,
  }))).sort((a,b)=>a.start-b.start || a.end-b.end);
  const merged:ChordRange[]=[];
  for (const c of visible) {
    const prev=merged.at(-1);
    if (!prev || prev.end<c.start || prev.end===c.start && prev.name!==c.name) merged.push(c);
    else if (prev.name===c.name) prev.end=Math.max(prev.end,c.end);
    else throw new Error('重叠片段的和弦标记冲突，请先处理同一时间的不同和弦。');
  }
  if (merged.length>100000) throw new Error('合并后的和弦数量超过单个片段的上限。');
  return merged;
}

/** Per-track, never flatten across instruments. Kept independent of a global
 * time selection: gaps are silent, not removed, and no neighbours ripple. */
export function planRegionJoin(p:Project, ids:ReadonlySet<string>, filter=''):RegionJoinPlan {
  if (ids.size<2) throw new Error('请在同一轨道上至少选择两个 MIDI 片段。');
  const tracks=new Map(p.tracks.map(t=>[t.id,t])), patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  const editable=arrangementTrackVisibility(p,filter).editable;
  const selected=new Map<string,Region[]>(), refs=new Map<string,number>();
  let found=0;
  for (const r of p.regions) {
    refs.set(r.patternId,(refs.get(r.patternId) ?? 0)+1);
    if (!ids.has(r.id)) continue;
    found++;
    if (!editable.has(r.trackId) || tracks.get(r.trackId)?.kind==='audio')
      throw new Error('选区含锁定、隐藏、折叠或音频轨道，请先缩小选区。');
    if (!patterns.has(r.patternId)) throw new Error('片段来源已失效。');
    const parts=selected.get(r.trackId) ?? [];
    parts.push(r);selected.set(r.trackId,parts);
  }
  if (found!==ids.size) throw new Error('选区包含失效的片段，请重新选择。');
  let used=0,loops=0,shared=0,gap=0,overlaps=0,starts=0,tails=0,outside=0,outsideChords=0,work=0;
  const rows:JoinedRow[]=[], usedRefs=new Map<string,number>(), joined=new Map<string,JoinedRow>();
  for (const track of p.tracks) {
    const parts=selected.get(track.id);
    if (!parts || parts.length<2) continue;
    if (track.sourceMidiTrack!==undefined) throw new Error(sourceIssue);
    const ordered=parts.slice().sort((a,b)=>a.start-b.start), first=ordered[0];
    if (parts.some(r=>!!r.muted!==!!first.muted))
      throw new Error('同轨包含静音与非静音片段，合并会改变播放结果。请先统一片段静音状态。');
    const row:JoinedRow={trackName:track.name,parts,first,end:first.start,starts:0,gap:0,overlaps:0};
    for (const r of ordered) {
      const pt=patterns.get(r.patternId)!;
      work+=pt.notes.length+(r.chords?.length ?? 0);
      if (work>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
      if (pt.midiEvents?.length) throw new Error(sourceIssue);
      usedRefs.set(pt.id,(usedRefs.get(pt.id) ?? 0)+1);
      if (r.start>row.end) row.gap+=r.start-row.end;
      if (r.start<row.end) row.overlaps++;
      if (r.start+r.length>=row.end) {row.end=r.start+r.length;row.endExclusive=r.midiEndExclusive;}
      if (row.end>MAX_PROJECT_TICK) throw new Error('合并后的片段超过工程时间范围。');
      if (refs.get(pt.id)!>1) shared++;
      if (r.loop) loops++;
      const end=r.offset+r.length;
      for (const chord of r.chords ?? []) if (chord.start<r.offset || chord.end>end) outsideChords++;
      for (const n of pt.notes) {
        if (n.midiSource) throw new Error(sourceIssue);
        if (n.tick<r.offset || n.tick>=end) outside++;
        const {first:begin,last}=occurrences(r,pt,n);
        if (last<begin) continue;
        const count=last-begin+1;
        starts+=count;row.starts+=count;
        if (starts>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
        const firstTail=Math.max(begin,Math.floor((end-n.duration-n.tick)/pt.length)+1);
        tails+=Math.max(0,last-firstTail+1);
      }
    }
    row.chords=joinChords(parts,first.start);
    used+=parts.length;gap+=row.gap;overlaps+=row.overlaps;
    joined.set(track.id,row);rows.push(row);
  }
  if (!rows.length) throw new Error('没有同轨的片段可合并。不同轨道不会混到一起。');
  const checked=new Set(usedRefs.keys());
  for (const r of p.regions) {
    const row=joined.get(r.trackId);
    if (!row || ids.has(r.id)) continue;
    if (r.start<row.end && r.start+r.length>row.first.start)
      throw new Error('合并范围内有未选的同轨片段，为避免遮盖它，请一并选择或缩小范围。');
    if (!checked.has(r.patternId)) {
      const pt=patterns.get(r.patternId)!;
      if (pt.midiEvents?.length || pt.notes.some(n=>n.midiSource)) throw new Error(sourceIssue);
      checked.add(r.patternId);
    }
  }
  const discard=new Set<string>();
  for (const [id,n] of usedRefs) if (refs.get(id)===n) discard.add(id);
  if (p.patterns.length-discard.size+rows.length>100000) throw new Error('合并后的音符源数量将超过工程上限。');
  return {project:p,ids,filter,rows,used,remaining:ids.size-used,loops,shared,starts,gap,overlaps,tails,
    outside,outsideChords,discard,needsConfirmation:outside+outsideChords>0};
}

function materialize(row:JoinedRow, patterns:ReadonlyMap<string,Pattern>, newId:()=>string) {
  const {first}=row;
  // Keep the first window's phase. For a crop at project tick 0, blindly
  // rebasing the pattern to zero can move the first note past a simultaneous
  // MIDI Program Change. Skip inaudible full cycles, not the partial crop.
  const anchor=patterns.get(first.patternId)!;
  const offset=first.loop ? first.offset%anchor.length : first.offset;
  const length=row.end-first.start;
  if (offset+length>MAX_PROJECT_TICK) throw new Error('保留起点偏移后超过工程时间范围。');
  const notes:Note[]=[];
  for (const r of row.parts) {
    const pattern=patterns.get(r.patternId)!;
    const items:{note:Note;cycle:number}[]=[];
    for (const n of pattern.notes) {
      const {first:begin,last}=occurrences(r,pattern,n);
      for (let cycle=begin;cycle<=last;cycle++) {
        const tick=r.start-first.start+(n.tick+cycle*pattern.length-r.offset);
        if (!Number.isSafeInteger(tick) || tick<0 || tick>=row.end-first.start)
          throw new Error('合并的起音越过片段边界，已取消。');
        items.push({note:{...n,id:newId(),tick:tick+offset},cycle});
      }
    }
    items.sort((a,b)=>a.cycle-b.cycle);
    for (const item of items) notes.push(item.note);
  }
  // Stable order at ties: original region array, then cycle, then source
  // note index. In particular, coincident unisons are *not* deduplicated.
  notes.sort((a,b)=>a.tick-b.tick);
  if (notes.length!==row.starts) throw new Error('合并的音符数量与预览不符。');
  const pt:Pattern={id:newId(),name:anchor.name,length:length+offset,notes};
  const {midiEndExclusive:_oldEnd,chords:_oldChords,...base}=first;
  const region:Region={...base,patternId:pt.id,offset,loop:false,length,
    ...(row.endExclusive===undefined ? {} : {midiEndExclusive:row.endExclusive}),
    ...(row.chords===undefined ? {} : {chords:row.chords.map(c=>({...c,start:c.start+offset,end:c.end+offset}))})};
  return {pt,region};
}

/** Build and validate a detached document first. The two assignment lines
 * below are the only mutation, inside the caller's single undo transaction. */
export function commitRegionJoin(draft:Project, preview:RegionJoinPlan, acceptVisibleOnly=false) {
  const p=isDraft(draft) ? current(draft) : draft;
  if (p!==preview.project) throw new Error('工程已变化，请重新选择片段。');
  const plan=planRegionJoin(p,preview.ids,preview.filter);
  if (plan.needsConfirmation && !acceptVisibleOnly) throw new Error('请确认仅保留片段范围内的起音与和弦。');
  const byId=new Map(p.patterns.map(pt=>[pt.id,pt])), fresh=idAllocator(p);
  const replace=new Map<string,Region>(), removed=new Set<string>(), added:Pattern[]=[];
  const tracks=new Set<string>(), results:Region[]=[];
  for (const row of plan.rows) {
    const {pt,region}=materialize(row,byId,fresh);
    added.push(pt);results.push(region);tracks.add(region.trackId);
    replace.set(region.id,region);
    for (const r of row.parts) if (r.id!==region.id) removed.add(r.id);
  }
  const candidate:Project={...p,
    patterns:[...p.patterns.filter(pt=>!plan.discard.has(pt.id)),...added],
    regions:p.regions.filter(r=>!removed.has(r.id)).map(r=>replace.get(r.id) ?? r)};
  validateProject(candidate);
  const issue=expansionError(candidate,true);
  if (issue) throw new Error(issue);
  assertNoteEditBudget(candidate);
  assertStableRegionMidi(p,candidate,tracks);
  draft.patterns=candidate.patterns;
  draft.regions=candidate.regions;
  return results;
}
