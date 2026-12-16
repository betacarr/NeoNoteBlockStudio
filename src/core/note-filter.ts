import { createMeterMap, type MeterMap } from './meter';
import { notePropertiesEqual } from './editor-commands';
import { MAX_PROJECT_TICK } from './expansion';
import { noteBlockMidiRange } from './instruments';
import { percussionKey } from './pitch-edit-safety';
import { MAX_ROLL_OCCURRENCES, type MultiRoll } from './multi-roll';
import type { Note, Project, Region, Track } from './types';

export type NoteScope = 'primary' | 'roll' | 'selection';
export type SelectionMode = 'replace' | 'add' | 'subtract';
export type RangeIssue='outside'|'low'|'high'|'format';
export const MUTE_STATES={
  note:'已静音音符', clear:'未设置音符静音', zero:'零力度', region:'在静音片段中', track:'在静音或未独奏轨道中',
} as const;
export type MuteState=keyof typeof MUTE_STATES;
export type NoteRule =
  | { kind:'mute-state'; state:MuteState }
  | { kind:'block-range'; issue:RangeIssue }
  | { kind:'highest'|'lowest'; includeSingle:boolean }
  | { kind:'pitch'|'position'|'any'|'duplicates'|'long-tail' }
  | { kind:'duration'; min:number; max:number }
  | { kind:'range'; low:number; high:number; soft:number; loud:number };
export const NOTE_TIMES={
  all:'全部时间', inside:'起音在循环区内', outside:'起音在循环区外',
  overlap:'与循环区有交集', contained:'完整落在循环区内',
  left:'延音跨过左边界', right:'延音跨过右边界',
} as const;
export type NoteTime=keyof typeof NOTE_TIMES;
export interface FilterOptions {
  scope:NoteScope; mode:SelectionMode; rule:NoteRule; time?:NoteTime;
}
interface Hit {
  note:Note; tick:number; region:Region; track:Track;
}
export interface NoteScopeSource {
  project:Project; primary:Region; roll?:MultiRoll; input: ReadonlySet<string>;
  hits:Hit[]; selected:Hit[]; safeIds:ReadonlySet<string>; meter:MeterMap;
  skipped:{protected:number; shared:number; cropped:number; silent:number}; clips:number;
}
export interface NoteSelectionPlan {
  source:NoteScopeSource; options:FilterOptions; next:ReadonlySet<string>;
  matched:number; clips:number; first:number; last:number; drum:number; changed:boolean;
  rangeInfo?:{low:number; high:number; format:number};
}

/** A short-lived read-only view. Use projected occurrence ids for multi-roll,
 * original ids for a single pattern. Never target another occurrence by accident. */
export function noteScopeSource(project:Project, primaryId:string, input:ReadonlySet<string>,
    editable:ReadonlySet<string>, roll?:MultiRoll, includeZeroVelocity=false):NoteScopeSource {
  if (roll?.problem) throw new Error(roll.problem);
  const primary=project.regions.find(r=>r.id===primaryId);
  const pattern=project.patterns.find(p=>p.id===primary?.patternId);
  const track=project.tracks.find(t=>t.id===primary?.trackId);
  if (!primary || !track || !pattern || roll && roll.primary.region!==primary)
    throw new Error('请先在钢琴卷帘打开要筛选的片段。');
  const counts=new Map<string,number>();
  for (const r of project.regions) counts.set(r.patternId,(counts.get(r.patternId) ?? 0)+1);
  const hits:Hit[]=[], selected:Hit[]=[], safeIds=new Set<string>(), clips=new Set<string>();
  const skipped={protected:0,shared:0,cropped:0,silent:0};
  for (const note of (roll?.pattern ?? pattern).notes) {
    const occurrence=roll?.byId.get(note.id);
    if (roll && !occurrence) throw new Error('音符来源已变化，请重新打开卷帘。');
    const r=occurrence?.source.region ?? primary, owner=occurrence?.source.track ?? track;
    if (owner.kind==='audio' || owner.locked || !editable.has(owner.id) || occurrence?.source.locked) { skipped.protected++; continue; }
    if (r.loop || counts.get(r.patternId)!==1) { skipped.shared++; continue; }
    const tick=roll ? note.tick : r.start+(note.tick-r.offset);
    if (tick<r.start || tick>=r.start+r.length) { skipped.cropped++; continue; }
    if (!includeZeroVelocity && !note.velocity) { skipped.silent++; continue; }
    if (hits.length>=MAX_ROLL_OCCURRENCES) throw new Error('可筛选音符超过 25 万个，请减少卷帘中的片段。');
    const hit={note,tick,region:r,track:owner};
    hits.push(hit); safeIds.add(note.id); clips.add(r.id);
    if (input.has(note.id)) selected.push(hit);
  }
  return {project,primary,roll,input,hits,selected,safeIds,meter:createMeterMap(project),skipped,clips:clips.size};
}

export type PitchRowMode = 'replace'|'add'|'toggle';

const pitchFamily=(track:Track)=>track.drumPresetId ? 'kit:'+track.drumPresetId : track.midiChannel===9 ? 'gm' : 'pitch';

/** A ruler gesture is a filter, not an edit. Keep the source family of the
 * current writing target: a GM trigger numbered 60 is not a pitched C4.
 * Toggle groups atomically so a partially selected row becomes complete. */
export function selectPitchRows(source:NoteScopeSource, from:number, to:number, mode:PitchRowMode) {
  if (![from,to].every(v=>Number.isInteger(v) && v>=0 && v<=127) ||
      !['replace','add','toggle'].includes(mode)) throw new Error('无效的琴键选区。');
  const target=source.project.tracks.find(track=>track.id===source.primary.trackId);
  if (!target || target.kind==='audio') throw new Error('请先选择音符片段。');
  const low=Math.min(from,to), high=Math.max(from,to);
  const next=new Set(mode==='replace' ? [] : source.selected.map(hit=>hit.note.id));
  const family=pitchFamily(target);
  const matches=source.hits.filter(hit=>hit.note.midi>=low && hit.note.midi<=high &&
    pitchFamily(hit.track)===family);
  const remove=mode==='toggle' && matches.every(hit=>next.has(hit.note.id));
  for (const hit of matches) {
    if (remove) next.delete(hit.note.id); else next.add(hit.note.id);
  }
  return next;
}

function samePosition(meter:MeterMap, tick:number) {
  // Relative to the actual beat in this bar. A partial bar at a time-signature
  // change must not introduce a later phase shift; there is no implicit snap.
  const p=meter.at(tick);
  return [p.numerator,p.denominator,p.beat,tick-p.beatStart].join(':');
}
const voicePitch=(hit:Hit)=>pitchFamily(hit.track)+':'+hit.note.midi;
const chordKey=(hit:Hit)=>JSON.stringify([hit.region.id,hit.track.id,hit.note.instrumentId ?? hit.track.instrumentId,hit.tick]);

/** Membership uses absolute arrangement time, not source ticks or pixels.
 * A duration-zero trigger is present for one tick. Playback can be toggled
 * off without discarding the saved left and right locators. */
function timeMatcher(p:Project, time:NoteTime='all'):(hit:Hit)=>boolean {
  if (time==='all') return ()=>true;
  if (typeof time!=='string' || !Object.hasOwn(NOTE_TIMES,time)) throw new Error('音符时间范围无效。');
  if (!p.cycle) throw new Error('请先在「播放」菜单设置循环范围，或在标尺上方拖动。');
  const {start,end}=p.cycle;
  return ({note,tick})=>{
    const release=tick+Math.max(1,note.duration);
    switch (time) {
      case 'inside': return start<=tick && tick<end;
      case 'outside': return tick<start || tick>=end;
      case 'overlap': return tick<end && release>start;
      case 'contained': return tick>=start && release<=end;
      case 'left': return tick<start && release>start;
      case 'right': return tick<end && release>end;
    }
  };
}

export function planCycleSelection(source:NoteScopeSource) {
  return planNoteSelection(source,{scope:source.roll?'roll':'primary',mode:'replace',rule:{kind:'any'},time:'inside'});
}

/** Selection alone: no note edits, no command history writes and no synthetic notes. */
export function planNoteSelection(source:NoteScopeSource, options:FilterOptions):NoteSelectionPlan {
  const {scope,mode,rule}=options;
  const matchesTime=timeMatcher(source.project,options.time);
  if (!['roll','primary','selection'].includes(scope) || !['replace','add','subtract'].includes(mode))
    throw new Error('请选择有效的筛选范围和操作。');
  if (!source.selected.length && (scope==='selection' || rule.kind==='pitch' || rule.kind==='position'))
    throw new Error('请先选择一个或多个可编辑的参考音符。');
  const candidates=scope==='roll' ? source.hits : scope==='selection' ? source.selected :
    source.hits.filter(hit=>hit.region.id===source.primary.id);
  const clips=new Set<string>(), next=new Set<string>(mode==='replace' ? [] : source.selected.map(hit=>hit.note.id));
  let matched=0, first=Infinity, last=-Infinity, drum=0;
  let rangeInfo:NoteSelectionPlan['rangeInfo'];
  function take(hit:Hit) {
    // Rank a complete chord first. A low sustained voice does not become
    // its top voice merely because the high note ends before the locator.
    if (!matchesTime(hit)) return;
    clips.add(hit.region.id); matched++;
    first=Math.min(first,hit.tick); last=Math.max(last,hit.tick);
    if (mode==='subtract') next.delete(hit.note.id); else next.add(hit.note.id);
  }
  if (rule.kind==='highest' || rule.kind==='lowest') {
    const bounds=new Map<string,{low:number;high:number}>();
    for (const hit of candidates) {
      if (pitchFamily(hit.track)!=='pitch') {if (matchesTime(hit)) drum++;continue;}
      const key=chordKey(hit), pitch=hit.note.midi, point=bounds.get(key);
      if (point) {point.low=Math.min(point.low,pitch);point.high=Math.max(point.high,pitch);}
      else bounds.set(key,{low:pitch,high:pitch});
    }
    for (const hit of candidates) {
      if (pitchFamily(hit.track)!=='pitch') continue;
      const point=bounds.get(chordKey(hit))!;
      if (point.low===point.high && !rule.includeSingle) continue;
      if (hit.note.midi===(rule.kind==='highest'?point.high:point.low)) take(hit);
    }
  } else if (rule.kind==='pitch' || rule.kind==='position') {
    const key=rule.kind==='pitch' ? voicePitch : (hit:Hit)=>samePosition(source.meter,hit.tick);
    const values=new Set(source.selected.map(key));
    for (const hit of candidates) if (values.has(key(hit))) take(hit);
  } else if (rule.kind==='any') {
    for (const hit of candidates) take(hit);
  } else if (rule.kind==='mute-state') {
    if (!Object.prototype.hasOwnProperty.call(MUTE_STATES,rule.state)) throw new Error('请选择有效的静音状态。');
    if (source.skipped.silent) throw new Error('请使用包含零力度音符的完整可编辑选区。');
    const solo=source.project.tracks.some(t=>t.solo);
    for (const hit of candidates) {
      const {note:n,region:r,track:t}=hit;
      if (rule.state==='note' ? n.muted : rule.state==='clear' ? !n.muted :
          rule.state==='zero' ? n.velocity===0 : rule.state==='region' ? r.muted : t.muted || solo && !t.solo)
        take(hit);
    }
  } else if (rule.kind==='block-range') {
    if (!['outside','low','high','format'].includes(rule.issue))
      throw new Error('请选择要检查的音域。');
    rangeInfo={low:0,high:0,format:0};
    const ranges=new Map(source.project.instruments.map(i=>[i.id,noteBlockMidiRange(i.rootMidi)]));
    for (const hit of candidates) {
      if (!matchesTime(hit)) continue;
      const {note:n,track:t}=hit;
      if (percussionKey(t,n)) {drum++;continue;}
      const bounds=ranges.get(n.instrumentId ?? t.instrumentId);
      if (!bounds) throw new Error('无法确定所选音符的实际乐器音域。');
      const pitch=n.midi+n.detune/100,low=pitch<bounds.min,high=pitch>bounds.max;
      // NBS serializes the integer key and signed fine pitch separately.
      const format=n.midi<21 || n.midi>108;
      if (low) rangeInfo.low++;
      if (high) rangeInfo.high++;
      if (format) rangeInfo.format++;
      if (rule.issue==='format' ? format : rule.issue==='low' ? low : rule.issue==='high' ? high : low || high)
        take(hit);
    }
  } else if (rule.kind==='duration') {
    const {min,max}=rule;
    if (![min,max].every(Number.isSafeInteger) || min<0 || max>MAX_PROJECT_TICK || min>max)
      throw new Error('时值须为从小到大的非负整数 tick。');
    for (const hit of candidates)
      if (min<=hit.note.duration && hit.note.duration<=max) take(hit);
  } else if (rule.kind==='duplicates') {
    // A layered Pling across regions is intentional surprisingly often.
    // Only a second *identical* source note in this very pattern qualifies.
    // The comparator also protects new Note fields not yet in the index.
    const originals=new Map<string,Note>();
    for (const hit of candidates) {
      const {note:n,region}=hit, m=n.midiSource;
      const key=JSON.stringify([region.id,n.tick,n.midi,n.duration,n.velocity,n.pan,n.height,n.detune,n.muted,
        n.instrumentId,n.sourceProgram,m?.onOrder,m?.offOrder,m?.releaseVelocity,m?.offSourceTrack]);
      const original=originals.get(key);
      if (!original) originals.set(key,n);
      else if (notePropertiesEqual(original,{...n,id:original.id})) take(hit);
    }
  } else if (rule.kind==='long-tail') {
    // Echo the trim tool's voice identity. Only a strictly *later*
    // attack counts; simultaneous unisons never qualify one another.
    const lanes=new Map<string,{at:number;next?:number}>();
    for (const hit of [...candidates].sort((a,b)=>b.tick-a.tick)) {
      const {track:t,note:n,tick}=hit;
      if (t.drumPresetId) { if (matchesTime(hit)) drum++; continue; }
      const key=JSON.stringify([t.id,n.midi,n.instrumentId ?? t.instrumentId,n.detune]);
      let lane=lanes.get(key);
      if (!lane || lane.at!==tick) {
        lane={at:tick,next:lane?.at};
        lanes.set(key,lane);
      }
      if (lane.next!==undefined && tick+n.duration>lane.next) take(hit);
    }
  } else if (rule.kind==='range') {
    const {low,high,soft,loud}=rule;
    if (![low,high].every(Number.isInteger) || low<0 || low>high || high>127)
      throw new Error('音高须为 0 到 127 之间的整数，且低音不能高于高音。');
    if (![soft,loud].every(Number.isFinite) || soft<0 || soft>loud || loud>100)
      throw new Error('力度范围须从小到大，且在 0% 到 100% 之间。');
    for (const hit of candidates) {
      const {midi,velocity}=hit.note;
      if (low<=midi && midi<=high && soft-1e-9<=velocity*100 && velocity*100<=loud+1e-9) take(hit);
    }
  } else throw new Error('筛选条件无效。');
  const changed=next.size!==source.input.size || [...next].some(id=>!source.input.has(id));
  return {source,options,next,matched,clips:clips.size,first,last,drum,changed,...(rangeInfo && {rangeInfo})};
}

/** Remember only owner geometry, not the whole projected roll. A filter result
 * must never turn into a selection of hidden or linked material later, even in
 * single-pattern view where raw note ids bypass the multi-roll write guard. */
export function filterOwners(source:NoteScopeSource, selected:ReadonlySet<string>):ReadonlyMap<string,Region> {
  const result=new Map<string,Region>();
  for (const hit of source.hits) if (selected.has(hit.note.id)) result.set(hit.region.id,hit.region);
  return result;
}

export function filterOwnersEditable(project:Project, editable:ReadonlySet<string>, owners:ReadonlyMap<string,Region>) {
  const aliases=new Set<string>(), seen=new Set<string>();
  for (const r of project.regions) {
    if (seen.has(r.patternId)) aliases.add(r.patternId);
    seen.add(r.patternId);
  }
  let count=0;
  for (const r of project.regions) {
    const original=owners.get(r.id);
    if (!original) continue;
    if (!editable.has(r.trackId) || r.loop || aliases.has(r.patternId) ||
        original.trackId!==r.trackId || original.patternId!==r.patternId ||
        original.start!==r.start || original.length!==r.length || original.offset!==r.offset) return false;
    count++;
  }
  return count===owners.size;
}

export function checkedSelection(source:NoteScopeSource, ids:ReadonlySet<string>):Set<string> {
  for (const id of ids) if (!source.safeIds.has(id)) throw new Error('选区含不可编辑的音符，请重新筛选。');
  return new Set(ids);
}
