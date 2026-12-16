import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { expansionError, loopNoteCycles, MAX_PROJECT_TICK } from './expansion';
import { isMidiChannelEvent } from './midi-events';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { flattenNotes, renderNoteEvents, validateProject } from './project';
import { idAllocator } from './session/identity';
import type { Pattern, Project, Region } from './types';

export const MAX_REPEAT_COPIES=128;
export interface RepeatOptions {
  copies:number; mode:'independent'|'linked'; range:'selection'|'cycle';
}
export interface RegionRepeatPlan {
  project:Project; ids:ReadonlySet<string>; filter:string; options:RepeatOptions;
  originals:Region[]; start:number; end:number; step:number; first:number; last:number;
  rows:number; count:number; triggers:number; linkedOwners:number; loops:number;
}
const tooMany='一次最多增加 8192 个片段、25 万次起音或音符及和弦，请减少重复次数。';
const routeIssue='来源轨含原始 MIDI 路由或控制消息，无法保证重复后的事件顺序。';
const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_PROJECT_TICK;

interface Window {start:number; end:number; added:boolean}
function verifyWindows(items:Window[],name:string) {
  let oldEnd=0,newEnd=0;
  items.sort((a,b)=>a.start-b.start || Number(a.added)-Number(b.added));
  for (const item of items) {
    if (item.added && newEnd>item.start) throw new Error('「'+name+'」的新副本互相重叠，请先缩小选区。');
    if ((item.added ? oldEnd : newEnd)>item.start)
      throw new Error('「'+name+'」的目标位置已有片段，不会覆盖或推移它。');
    if (item.added) newEnd=item.end; else oldEnd=Math.max(oldEnd,item.end);
  }
}

function noteCount(r:Region, pattern:Pattern) {
  let count=0;
  for (const n of pattern.notes) {
    if (r.loop) {
      const {first,last}=loopNoteCycles(n.tick,pattern.length,r.offset,r.length);
      count+=Math.max(0,last-first+1);
    } else if (n.tick>=r.offset && n.tick<r.offset+r.length) count++;
  }
  return count;
}

/** The first block starts exactly at the source window's right edge. Every
 * copy is translated from the original ticks. No accumulated rounding,
 * playhead snapping, overwrites, ripple edits or tempo-map duplication. */
export function planRegionRepeat(p:Project, ids:ReadonlySet<string>, options:RepeatOptions, filter=''):RegionRepeatPlan {
  const {copies,mode,range}=options;
  if (!Number.isInteger(copies) || copies<1 || copies>MAX_REPEAT_COPIES)
    throw new Error('新增份数必须是 1 至 '+MAX_REPEAT_COPIES+' 的整数。');
  if (!['linked','independent'].includes(mode) || !['selection','cycle'].includes(range))
    throw new Error('重复方式无效。');
  if (!ids.size) throw new Error('请先选择要重复的 MIDI 片段。');
  const count=ids.size*copies;
  if (count>8192) throw new Error(tooMany);
  if (p.regions.length+count>100000 || mode==='independent' && p.patterns.length+count>100000)
    throw new Error('新增片段或音符源会超出工程数量上限。');
  const editable=arrangementTrackVisibility(p,filter).editable;
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt])), tracks=new Map(p.tracks.map(t=>[t.id,t]));
  const sources=new Set<string>(), originals:Region[]=[], windows=new Map<string,Window[]>();
  let first=Infinity,last=0,loops=0,work=0,triggers=0,linkedOwners=0;
  for (const r of p.regions) {
    if (!ids.has(r.id)) continue;
    const track=tracks.get(r.trackId), pattern=patterns.get(r.patternId);
    if (!track || !pattern || !editable.has(r.trackId) || track.kind==='audio')
      throw new Error('选区含锁定、隐藏、折叠、音频或失效轨道，请先缩小选区。');
    work+=copies*(pattern.notes.length+(r.chords?.length ?? 0));
    if (work>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
    if (track.sourceMidiTrack!==undefined || pattern.midiEvents?.length || pattern.notes.some(n=>n.midiSource))
      throw new Error(routeIssue);
    triggers+=copies*noteCount(r,pattern);
    if (triggers>MAX_ROLL_OCCURRENCES) throw new Error(tooMany);
    sources.add(r.patternId);originals.push(r);
    if (!windows.has(r.trackId)) windows.set(r.trackId,[]);
    first=Math.min(first,r.start);last=Math.max(last,r.start+r.length);
    if (r.loop) loops++;
  }
  if (originals.length!==ids.size) throw new Error('片段选区已变化，请重新选择。');
  let start=first,end=last;
  if (range==='cycle') {
    const c=p.cycle;
    if (!c || !valid(c.start) || !valid(c.end) || c.end<=c.start)
      throw new Error('请先在编曲标尺上拖出有效的循环范围。');
    if (first<c.start || last>c.end) throw new Error('标尺循环必须完整包住所有所选片段。');
    start=c.start;end=c.end;
  }
  const step=end-start;
  if (step<1 || !valid(end+copies*step)) throw new Error('最后一份会超出工程时间范围。');
  for (const r of p.regions) {
    if (mode==='linked' && !ids.has(r.id) && sources.has(r.patternId)) {
      if (!editable.has(r.trackId)) throw new Error('原音符源还被锁定、折叠或隐藏的轨道引用，请改用独立副本。');
      linkedOwners++;
    }
    const list=windows.get(r.trackId);
    if (list) list.push({start:r.start,end:r.start+r.length,added:false});
  }
  for (const r of originals) {
    const list=windows.get(r.trackId)!;
    for (let i=1;i<=copies;i++) {
      const at=r.start+i*step;
      list.push({start:at,end:at+r.length,added:true});
    }
  }
  for (const [id,items] of windows) verifyWindows(items,tracks.get(id)!.name);
  return {project:p,ids,filter,options:{...options},originals,start,end,step,first:first+step,last:last+copies*step,
    rows:windows.size,count,triggers,linkedOwners,loops};
}

interface Sound {
  voice:string; owner:string; track:string; start:number; end:number; occurrence:number;
}

/** Clips that just touch are legal. Their sounds can still overlap: a tail
 * beyond the old clip, or a large left offset sorting the new note-on before
 * a previous same-tick note-off, will cut the new note off. Keep at most the
 * latest two distinct owners per pitch/channel to test this in linear space. */
function assertNoNewReleaseConflicts(notes:Sound[]) {
  const pending=new Map<string,Sound[]>();
  for (const item of notes.sort((a,b)=>a.start-b.start)) {
    const active=pending.get(item.voice) ?? [];
    const previous=active.find(x=>x.owner!==item.owner);
    if (previous && (previous.end>item.start || previous.end===item.start &&
        (previous.track!==item.track || previous.occurrence>item.occurrence || previous.start===previous.end)))
      throw new Error('副本与同通道同音的尾音重叠，或同刻收音顺序不明确。请用更长的标尺循环留出空隙。');
    const same=active.find(x=>x.owner===item.owner);
    if (!same) active.push(item);
    else if (same.end<item.end) Object.assign(same,item);
    else if (same.end===item.end) {
      if (same.track!==item.track) same.track='';
      same.occurrence=Math.max(same.occurrence,item.occurrence);
      same.start=Math.max(same.start,item.start);
    }
    active.sort((a,b)=>b.end-a.end);
    if (active.length>2) active.pop();
    pending.set(item.voice,active);
  }
}

/** Include pre-existing clips on the same MIDI channels, even on other rows.
 * A mapped drum row is emitted on one isolated channel per instrument, so
 * compare its rendered and rounded hits rather than its unexpanded trigger. */
function verifyPlayback(p:Project, plan:RegionRepeatPlan, added:Set<string>) {
  const rows=new Set(plan.originals.map(r=>r.trackId)), channels=new Map<string,number>();
  const touched=new Set<number>(), mapped=new Set<string>();
  for (const [i,t] of p.tracks.entries()) {
    if (t.drumPresetId) {if (rows.has(t.id)) mapped.add(t.id);continue;}
    const channel=t.midiChannel ?? i%16;
    channels.set(t.id,channel);
    if (rows.has(t.id)) touched.add(channel);
  }
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt])), needed=new Set<string>();
  let visits=0,starts=0;
  const checkLimit='核对涉及的起音数量过多，请在较小的工程中操作。';
  for (const r of p.regions) {
    const pt=patterns.get(r.patternId)!;
    visits+=pt.notes.length;
    if (visits>2*MAX_ROLL_OCCURRENCES) throw new Error(checkLimit);
    starts+=noteCount(r,pt);
    if (starts>2*MAX_ROLL_OCCURRENCES) throw new Error(checkLimit);
    if (touched.has(channels.get(r.trackId)!) && !needed.has(pt.id)) {
      needed.add(pt.id);
      if (pt.midiEvents?.some(e=>isMidiChannelEvent(e.event)) || pt.notes.some(n=>n.midiSource))
        throw new Error('同通道还有原始 MIDI 路由或控制消息，无法保证收音次序。');
    }
  }
  if (p.midi?.conductor.some(e=>isMidiChannelEvent(e.event) && touched.has(e.event.channel)))
    throw new Error('同通道有全局 MIDI 控制消息，无法保证重复后的动态。');
  // Run the actual playback guards before changing the session. Non-drum
  // MIDI uses the original dry note (not its Delay echoes).
  const events=p.tracks.some(t=>t.drumPresetId || t.delay?.enabled)
    ? renderNoteEvents(p,true).notes : flattenNotes(p,true);
  const sounds:Sound[]=[];
  for (const n of events) {
    const drum=mapped.has(n.trackId), channel=channels.get(n.trackId);
    if (!drum && (n.delaySource || channel===undefined || !touched.has(channel))) continue;
    if (n.velocity<=0) continue;
    const start=Math.round(n.absoluteTick), end=start+Math.max(0,Math.round(n.duration));
    if (added.has(n.regionId) && (!valid(start) || !valid(end)))
      throw new Error('副本中的音符或尾音超过工程时间范围。');
    sounds.push({voice:JSON.stringify(drum ? [n.trackId,n.effectiveInstrument,n.midi] : [channel,n.midi]),
      owner:added.has(n.regionId)?n.regionId:'',track:n.trackId,start,end,
      occurrence:drum?0:n.absoluteTick-n.tick});
  }
  assertNoNewReleaseConflicts(sounds);
}

export function commitRegionRepeat(draft:Project, preview:RegionRepeatPlan) {
  const p=isDraft(draft) ? current(draft) : draft;
  if (p!==preview.project) throw new Error('工程已变化，请重新选择片段。');
  const plan=planRegionRepeat(p,preview.ids,preview.options,preview.filter), fresh=idAllocator(p);
  const lookup=new Map(p.patterns.map(pt=>[pt.id,pt])),patterns:Pattern[]=[],regions:Region[]=[];
  for (let i=1;i<=plan.options.copies;i++) {
    for (const r of plan.originals) {
      const source=lookup.get(r.patternId)!;
      let patternId=r.patternId;
      if (plan.options.mode==='independent') {
        patternId=fresh();
        patterns.push({...source,id:patternId,notes:source.notes.map(n=>({...n,id:fresh()})),
          ...(source.midiEvents ? {midiEvents:[]} : {})});
      }
      regions.push({...r,patternId,id:fresh(),start:r.start+i*plan.step,
        ...(r.chords ? {chords:r.chords.map(c=>({...c}))} : {})});
    }
  }
  const candidate:Project={...p,regions:p.regions.concat(regions),
    patterns:patterns.length ? p.patterns.concat(patterns) : p.patterns};
  validateProject(candidate);
  const issue=expansionError(candidate,true);
  if (issue) throw new Error(issue);
  assertNoteEditBudget(candidate);
  verifyPlayback(candidate,plan,new Set(regions.map(r=>r.id)));
  if (patterns.length) draft.patterns=candidate.patterns;
  draft.regions=candidate.regions;
  return regions;
}
