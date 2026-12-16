import { current,isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { MAX_PROJECT_TICK } from './expansion';
import { MAX_ROLL_OCCURRENCES,occurrenceId } from './multi-roll';
import { assertNoteEditBudget } from './note-edit';
import { planNoteGlue } from './note-glue';
import { openShapeSource,type ShapeSource } from './note-shape';
import { pitchChannel } from './pitch-edit-safety';
import { uid,validateProject } from './project';
import { releaseTimeline,verifyReleases } from './release-safety';
import type { Note,Project } from './types';

export type SplitCommand =
  | {kind:'cut'; tick:number}
  | {kind:'divide'; pieces:number}
  | {kind:'step'; ticks:number};
export type ArticulationCommand = SplitCommand | { kind:'glue' };
export interface Piece { tick:number; duration:number; midiSource?:Note['midiSource'] }
export interface ArticulationPlan {
  source:ShapeSource; command:ArticulationCommand; changes:ReadonlyMap<string,Piece[]>;
  cutRows:{track:string; midi:number; at:number; end:number; parts:number; attacks:number[]}[];
  added:number; removed:number; skipped:number; warnings:string[];
}
function check(cmd:SplitCommand) {
  switch (cmd.kind) {
    case 'cut': if (Number.isSafeInteger(cmd.tick) && cmd.tick>=0 && cmd.tick<=MAX_PROJECT_TICK) return;
      throw new Error('播放头位置无效。');
    case 'divide': if (Number.isInteger(cmd.pieces) && cmd.pieces>=2 && cmd.pieces<=64) return;
      throw new Error('等分数须为 2–64 的整数。');
    case 'step': if (Number.isSafeInteger(cmd.ticks) && cmd.ticks>0 && cmd.ticks<=MAX_PROJECT_TICK) return;
      throw new Error('请输入至少 1 tick 的整数间距。');
    default: throw new Error('未知切分方式。');
  }
}

/** Each note remains an exact partition [attack, original release). Round
 * absolute boundaries independently rather than accumulating drift. */
function pieces(n:Note, at:number, cmd:SplitCommand, remaining:number):Piece[] {
  const count=cmd.kind==='cut' ? (at<cmd.tick && cmd.tick<at+n.duration ? 2 : 1)
    : cmd.kind==='divide' ? cmd.pieces : Math.ceil(n.duration/cmd.ticks);
  if (count<=1) return [];
  if (count>n.duration) throw new Error('有音符不足以等分，每段至少需要 1 tick。');
  if (count>1024 || count-1>remaining) throw new Error('单音超过 1024 段或卷帘超过 25 万个音符，请增大间距或缩小选区。');
  const result:Piece[]=[];
  for (let i=0,previous=0; i<count; i++) {
    const end=i===count-1 ? n.duration : cmd.kind==='cut' ? cmd.tick-at :
      cmd.kind==='step' ? (i+1)*cmd.ticks : Math.round(n.duration*(i+1)/count);
    const part:Piece={tick:n.tick+previous,duration:end-previous};
    // Retain original outer orders, release velocity and source only on the
    // actual matching ends. At each new seam off sorts strictly before on.
    if (n.midiSource) {
      if (!i) part.midiSource={onOrder:n.midiSource.onOrder,offOrder:0,releaseVelocity:0};
      if (i===count-1) part.midiSource={...n.midiSource,onOrder:1e12};
    }
    result.push(part);previous=end;
  }
  return result;
}

function gridCollisions(hits:ReturnType<typeof releaseTimeline>['hits'], changes:ReadonlyMap<string,Piece[]>, ppq:number, grid:number) {
  const occupied=new Map<number,{cell:number;fresh:boolean}>();
  let collisions=0;
  for (const {at,note:n,channel} of hits) {
    const key=channel*128+n.midi;
    const attacks=changes.get(n.id);
    const add=(tick:number,fresh:boolean)=>{
      const cell=Math.floor(tick*grid/ppq),prev=occupied.get(key);
      if (prev && prev.cell===cell && (fresh || prev.fresh)) collisions++;
      occupied.set(key,{cell,fresh});
    };
    add(at,false);
    if (attacks) for (let i=1;i<attacks.length;i++) add(at+attacks[i].tick-n.tick,true);
  }
  return collisions;
}

export function planArticulation(s:ShapeSource, command:ArticulationCommand):ArticulationPlan {
  if (command.kind==='glue') return planNoteGlue(s);
  check(command);
  const p=s.project, routes=new Map(p.tracks.map((t,i)=>[t.id,pitchChannel(t,i)]));
  const ends=new Map(p.patterns.map(pt=>[pt.id,pt.length]));
  const changes=new Map<string,Piece[]>(), first=new Map<string,number>(), channels=new Set<number>();
  const cutRows:ArticulationPlan['cutRows']=[], warnings:string[]=[];
  const count=s.roll?.pattern.notes.length ?? s.pattern.notes.length;
  let added=0, delay=false;
  for (const hit of s.selected) {
    const n=s.roll?.byId.get(hit.note.id)?.original ?? hit.note;
    if (!n.duration) continue;
    const parts=pieces(n,hit.tick,command,MAX_ROLL_OCCURRENCES-count-added);
    if (!parts.length) continue;
    if (hit.track.drumPresetId)
      throw new Error('映射鼓组一次触发可能包含多个子音，请用鼓组步进或排除这些触发键。');
    if (hit.tick+n.duration>hit.region.start+hit.region.length || n.tick+n.duration>ends.get(hit.region.patternId)!)
      throw new Error('有尾音越过片段或音符源末端，请先调整边界。');
    const channel=routes.get(hit.track.id);
    if (channel===undefined || changes.has(n.id)) throw new Error('音符来源不唯一，请重新选择。');
    channels.add(channel);
    first.set(n.id,parts[0].duration);
    changes.set(n.id,parts);added+=parts.length-1;
    delay ||= !!hit.track.delay?.enabled;
    if (cutRows.length<5) cutRows.push({track:hit.track.name,midi:n.midi,at:hit.tick,end:hit.tick+n.duration,
      parts:parts.length,attacks:parts.slice(1,4).map(v=>hit.tick+v.tick-n.tick)});
  }
  if (added) {
    const line=releaseTimeline(p,channels,true);
    if (verifyReleases(p,line,first)) warnings.push('同通道含延音踏板，新起音可能叠响。');
    if (delay) warnings.push('已启用 Delay，新起音也会产生回声。');
    const eight=gridCollisions(line.hits,changes,p.ppq,8), twelve=gridCollisions(line.hits,changes,p.ppq,12);
    if (eight || twelve) warnings.push('NBS 同音可能落在同一格：8 格/拍 '+eight+' 处，12 格/拍 '+twelve+' 处。');
  }
  return {source:s,command:{...command},changes,cutRows,added,removed:0,skipped:s.ids.size-changes.size,warnings};
}

/** Allocate real IDs only after every target and safety check passed. Preserve
 * the original first part ID, and select new occurrences, not raw pattern IDs. */
export function commitArticulation(project:Project,plan:ArticulationPlan,accepted=false,overviewCount=0) {
  const p=isDraft(project)?current(project):project, old=plan.source;
  if (p!==old.project) throw new Error('工程已变化，请重新打开时值编辑。');
  const source=openShapeSource(p,old.primary.id,old.ids,arrangementTrackVisibility(p,'').editable,old.roll);
  const checked=planArticulation(source,plan.command);
  if (checked.added!==plan.added || checked.removed!==plan.removed || checked.changes.size!==plan.changes.size ||
      [...checked.changes].some(([id,v])=>{
        const parts=plan.changes.get(id);
        return !parts || parts.length!==v.length || v.some((a,i)=>a.tick!==parts[i].tick || a.duration!==parts[i].duration);
      })) throw new Error('音符目标已变化，请重新预览。');
  if (!checked.changes.size) return new Set(source.ids);
  if (overviewCount+checked.added-checked.removed>MAX_ROLL_OCCURRENCES) throw new Error('返回多片段卷帘时将超过 25 万个音符，请缩小范围。');
  if (checked.warnings.length && !accepted) throw new Error('请先核对重触发提示。');
  const owners=new Map(source.selected.map(h=>[h.region.patternId,h.region]));
  const ids=new Set(source.ids);
  const patterns=p.patterns.map(pt=>{
    const r=owners.get(pt.id);
    if (!r || !pt.notes.some(n=>checked.changes.has(n.id))) return pt;
    const notes=pt.notes.flatMap(n=>{
      const parts=checked.changes.get(n.id);
      if (!parts) return [n];
      if (!parts.length) {ids.delete(source.roll ? occurrenceId(r,0,n.id) : n.id);return [];}
      const {midiSource:_,...rest}=n;
      return parts.map((part,i)=>{
        const id=i ? uid() : n.id;
        if (i) ids.add(source.roll ? occurrenceId(r,0,id) : id);
        return {...rest,...part,id};
      });
    });
    return {...pt,notes};
  });
  const next={...p,patterns};
  validateProject(next);
  assertNoteEditBudget(next);
  project.patterns=patterns;
  return ids;
}
