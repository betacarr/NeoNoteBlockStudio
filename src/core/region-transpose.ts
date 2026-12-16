import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { inspectPitchMidi, percussionKey, pitchChannel, pitchCapacityError, verifyPitchSeams } from './pitch-edit-safety';
import { noteBlockMidiRange } from './instruments';
import { MAX_ROLL_OCCURRENCES, type MultiRoll } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { validateProject } from './project';
import type { Pattern, Project, Track } from './types';

interface Target {
  track:Track;
  // Each note contributes an inclusive interval of *integer* global shifts.
  // MC playback includes detune; OpenNBS stores the raw key and fine pitch separately.
  intervals:{min:number;max:number}[];
  before:number;
}
export interface TransposeNotes {
  primaryId:string; ids:ReadonlySet<string>; roll?:MultiRoll;
}
export interface TransposeSource {
  selection?:TransposeNotes;
  project:Project; ids:ReadonlySet<string>; filter:string;
  rows:Target[]; noteIds:Set<string>; patternIds:Set<string>; clips:number; channels:Set<number>;
  implicitChannelRows:string[]; drums:number; cropped:number; silent:number; references:boolean; pitchBend:boolean;
  lowest:number; highest:number; commonMin:number; commonMax:number;
}
export interface RegionTransposePlan {
  source:TransposeSource; semitones:number; outside:number; before:number;
  range:{name:string; trackId:string; before:number; after:number; count:number}[];
}
/** Keep the arrangement selection for stale checks, but only validate/write
 * clips actually targeted by the Piano Roll. A visible, unselected loop or
 * locked reference clip must not prevent correction of an independent part. */
function transposeScope(p:Project, ids:ReadonlySet<string>, selection:TransposeNotes|undefined,
    tracks:ReadonlyMap<string,Track>, patterns:ReadonlyMap<string,Pattern>) {
  if (!selection) return {clipIds:ids};
  const {primaryId,roll}=selection;
  if (!selection.ids.size) throw new Error('请先在钢琴卷帘中选择音符。');
  if (selection.ids.size>MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
  if (roll?.problem) throw new Error(roll.problem);
  const stale='卷帘音符来源已变化，请重新选择。';
  const regions=new Map(p.regions.map(r=>[r.id,r])), primary=regions.get(primaryId);
  if (!primary || !ids.has(primaryId) || roll && roll.primary.region!==primary) throw new Error(stale);
  const clipIds=new Set<string>(), keys=new Map<string,string>();
  for (const id of selection.ids) {
    const hit=roll?.byId.get(id);
    if (roll && !hit) throw new Error(stale);
    const r=hit?.source.region ?? primary, key=hit?.original.id ?? id;
    if (hit && (tracks.get(r.trackId)!==hit.source.track || patterns.get(r.patternId)!==hit.source.pattern))
      throw new Error(stale);
    if (hit?.source.locked) throw new Error('选区包含锁定轨道或关联副本。');
    if (hit?.source.linked) throw new Error('选区含循环或共享音符源，请先「展开片段循环」或「原位解除共享」。');
    if (keys.has(key) || !ids.has(r.id) || regions.get(r.id)!==r) throw new Error(stale);
    keys.set(key,r.id); clipIds.add(r.id);
  }
  return {clipIds,keys};
}

export function openTransposeSource(p:Project, ids:ReadonlySet<string>, filter='', selection?:TransposeNotes):TransposeSource {
  if (!ids.size) throw new Error('请先在编曲区选中 MIDI 片段。');
  const editable=arrangementTrackVisibility(p,filter).editable;
  const ranges=new Map(p.instruments.map(i=>[i.id,noteBlockMidiRange(i.rootMidi)]));
  const tracks=new Map(p.tracks.map(t=>[t.id,t])), patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  const {clipIds,keys}=transposeScope(p,ids,selection,tracks,patterns);
  let selectedFound=0;
  const routes=new Map(p.tracks.map((t,i)=>[t.id,pitchChannel(t,i)]));
  const implicitChannelRows=new Map<string,string>();
  const owners=new Map<string,number>();
  for (const r of p.regions) owners.set(r.patternId,(owners.get(r.patternId) ?? 0)+1);
  const rows=new Map<string,Target>(), noteIds=new Set<string>(),patternIds=new Set<string>(),channels=new Set<number>();
  let lowest=127,highest=0,commonMin=-127,commonMax=127, found=0, drums=0, cropped=0,silent=0,visits=0;
  let references=!!p.chordTrack?.length;
  for (const r of p.regions) {
    if (!clipIds.has(r.id)) continue;
    found++;
    const t=tracks.get(r.trackId), pattern=patterns.get(r.patternId), channel=routes.get(r.trackId);
    if (!t || !pattern || channel===undefined || !editable.has(t.id) || t.kind==='audio')
      throw new Error('选区含锁定、隐藏、折叠、音频或无效轨道。');
    if (r.loop || owners.get(r.patternId)!==1)
      throw new Error('选区含循环或共享音符源，请先「展开片段循环」或「原位解除共享」。');
    visits+=pattern.notes.length;
    if (visits>MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
    for (const n of pattern.notes) {
      if (keys && keys.get(n.id)!==r.id) continue;
      if (keys) selectedFound++;
      const local=n.tick-r.offset;
      if (keys && (local<0 || local>=r.length)) throw new Error('请仅选择片段裁剪范围内的音符。');
      if (local<0 || local>=r.length) {cropped++;continue;}
      if (n.velocity<=0) {silent++;continue;}
      const ins=n.instrumentId ?? t.instrumentId;
      // Explicit GM 10 and mapped kits are unambiguously keys, not pitches.
      // An ordinary tenth NBS row, however, is not necessarily percussion:
      // never omit it silently just because the MIDI writer falls back to 10.
      if (percussionKey(t,n)) {drums++;continue;}
      if (channel===9) implicitChannelRows.set(t.id,t.name);
      const range=ranges.get(ins);
      if (!range) throw new Error('无法确定片段的乐器音域。');
      references ||= !!r.chords?.length;
      let row=rows.get(t.id);
      if (!row) {row={track:t,intervals:[],before:0};rows.set(t.id,row);}
      const pitch=n.midi+n.detune/100;
      const min=Math.ceil(range.min-pitch), max=Math.floor(range.max-pitch);
      row.intervals.push({min,max});
      if (min>0 || max<0) row.before++;
      commonMin=Math.max(commonMin,min,21-n.midi);
      commonMax=Math.min(commonMax,max,108-n.midi);
      lowest=Math.min(lowest,n.midi); highest=Math.max(highest,n.midi);
      noteIds.add(n.id);patternIds.add(pattern.id);channels.add(channel);
    }
  }
  if (keys && keys.size!==selectedFound) throw new Error('音符选区已变化，请重新选择。');
  if (found!==clipIds.size) throw new Error('片段选区已变化，请重新选择。');
  if (!noteIds.size) throw new Error('没有可移调的旋律音符。保留鼓组、打击乐、第 10 通道与静默音符。');
  const expression=inspectPitchMidi(p,channels,routes);
  return {project:p,ids,filter,selection,rows:p.tracks.flatMap(t=>rows.get(t.id) ?? []),noteIds,patternIds,channels,
    clips:patternIds.size, implicitChannelRows:[...implicitChannelRows.values()], drums,cropped,silent,lowest,highest,commonMin,commonMax,
    references:references || expression.references,pitchBend:expression.pitchBend};
}

/** Rank only exact, global semitone shifts that keep every raw NBS key.
 * Intervals are inclusive. Difference counts avoid rescanning a long score
 * for every candidate. This is a range preview, not a MIDI seam clearance. */
export function leastOutsideShifts(source:TransposeSource) {
  const lo=21-source.lowest, hi=108-source.highest;
  if (lo>hi) return;
  const delta=new Int32Array(hi-lo+2);
  for (const row of source.rows) for (const {min,max} of row.intervals) {
    const start=Math.max(lo,min), end=Math.min(hi,max);
    if (start>end) continue;
    delta[start-lo]++;
    delta[end-lo+1]--;
  }
  let best=-1, covered=0;
  const steps:number[]=[];
  for (let step=lo; step<=hi; step++) {
    covered+=delta[step-lo];
    if (covered<best) continue;
    if (covered>best) {
      steps.length=0;
      best=covered;
    }
    steps.push(step);
  }
  // A tie must never encourage gratuitous pitch changes. Otherwise show
  // the closest equally good candidate from each side, nearest first.
  const down=steps.filter(n=>n<0).pop(), up=steps.find(n=>n>0);
  const nearest=steps.includes(0)?[0]:[down,up].filter((n):n is number=>n!==undefined)
    .sort((a,b)=>Math.abs(a)-Math.abs(b) || a-b);
  return {outside:source.noteIds.size-best, nearest};
}

export function planRegionTranspose(source:TransposeSource, semitones:number):RegionTransposePlan {
  if (!Number.isInteger(semitones) || Math.abs(semitones)>127)
    throw new Error('请输入 −127 到 +127 之间的整数半音。');
  const lo=source.lowest+semitones,hi=source.highest+semitones;
  if (lo<0 || hi>127) throw new Error('移调后超出 MIDI 0–127，不能截断或折回八度。');
  if (semitones && (lo<21 || hi>108))
    throw new Error('移调后超出 NBS 可保存的 MIDI 21–108，无法无损导出。请改用其它移调量。');
  let outside=0,before=0;
  const range=source.rows.map(row=>{
    let after=0;
    for (const r of row.intervals) if (semitones<r.min || semitones>r.max) after++;
    outside+=after; before+=row.before;
    return {trackId:row.track.id,name:row.track.name,after,before:row.before,count:row.intervals.length};
  });
  return {source,semitones,outside,before,range};
}

export function commitRegionTranspose(project:Project, plan:RegionTransposePlan, acceptWarning=false) {
  const p=isDraft(project)?current(project):project, old=plan.source;
  if (old.project!==p) throw new Error('工程已变化，请重新选择片段。');
  const source=openTransposeSource(p,old.ids,old.filter,old.selection);
  if (source.noteIds.size!==old.noteIds.size || [...source.noteIds].some(id=>!old.noteIds.has(id)))
    throw new Error('移调对象已变化，请重新选择片段。');
  const {semitones,outside}=planRegionTranspose(source,plan.semitones);
  if (!semitones) return false;
  if ((outside || source.references || source.pitchBend || source.implicitChannelRows.length) && !acceptWarning)
    throw new Error('请先核对音域、通道、和弦标记或弯音提示。');
  verifyPitchSeams(p,source.channels,n=>source.noteIds.has(n.id) ? n.midi+semitones : n.midi);
  const patterns=p.patterns.map(pt=>!source.patternIds.has(pt.id)?pt:{...pt,
    notes:pt.notes.map(n=>source.noteIds.has(n.id) ? {...n,midi:n.midi+semitones} : n)});
  const next={...p,patterns};
  validateProject(next);
  assertNoteEditBudget(next);
  project.patterns=patterns;
  return true;
}
