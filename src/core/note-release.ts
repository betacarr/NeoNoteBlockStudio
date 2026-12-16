import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { MAX_PROJECT_TICK } from './expansion';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { checkLegato, legatoTargets, type LegatoCommand, type LegatoCounts } from './legato';
import { assertNoteEditBudget } from './note-edit';
import { openShapeSource, type ShapeSource } from './note-shape';
import { percussionKey, pitchChannel } from './pitch-edit-safety';
import { validateProject } from './project';
import { releaseTimeline, verifyReleases } from './release-safety';
import type { Project } from './types';

export type ReleaseCommand =
  | { kind:'fixed'; ticks:number }
  | { kind:'scale'; percent:number }
  | { kind:'latest' }
  | { kind:'playhead'; tick:number }
  | LegatoCommand;
export interface ReleasePlan {
  source: ShapeSource; command: ReleaseCommand; changes: ReadonlyMap<string,number>;
  releaseRows: {track:string; midi:number; at:number; before:number; after:number}[];
  longer:number; shorter:number; drums:number; triggers:number; unchanged:number;
  warnings:string[]; targetEnd?:number; legato?:LegatoCounts;
}
function checkCommand(command: ReleaseCommand) {
  switch (command.kind) {
    case 'fixed':
      if (Number.isSafeInteger(command.ticks) && command.ticks>0 && command.ticks<=MAX_PROJECT_TICK) return;
      throw new Error('请输入至少 1 tick 的整数时值。');
    case 'scale':
      if (Number.isInteger(command.percent) && command.percent>=1 && command.percent<=400) return;
      throw new Error('请输入 1–400 的整数百分比。');
    case 'playhead':
      if (Number.isSafeInteger(command.tick) && command.tick>=0 && command.tick<=MAX_PROJECT_TICK) return;
      throw new Error('播放头位置无效。');
    case 'latest': return;
    case 'legato': return checkLegato(command);
    default: throw new Error('未知时值命令。');
  }
}

export function planReleases(s: ShapeSource, command: ReleaseCommand): ReleasePlan {
  checkCommand(command);
  if (s.ids.size>MAX_ROLL_OCCURRENCES) throw new Error('选区过大，请分批调整。');
  const p=s.project, routes=new Map(p.tracks.map((t,i)=>[t.id,pitchChannel(t,i)]));
  const changes = new Map<string,number>(), channels = new Set<number>();
  const releaseRows: ReleasePlan['releaseRows'] = [], warnings: string[] = [];
  let longer=0, shorter=0, unchanged=0, drums=0, triggers=0, latest=0;
  let delay=false, implicitDrums=false;
  const eligible = s.selected.flatMap(hit => {
    const n = s.roll?.byId.get(hit.note.id)?.original ?? hit.note;
    if (percussionKey(hit.track,n)) { drums++; return []; }
    if (!n.duration) { triggers++; return []; }
    latest=Math.max(latest,hit.tick+n.duration);
    return [{hit,n}];
  });
  const timeline = command.kind==='legato' && eligible.length ?
    releaseTimeline(p,new Set(eligible.map(({hit})=>routes.get(hit.track.id)!))) : undefined;
  const legato = command.kind==='legato' && timeline ?
    legatoTargets(timeline.hits,new Set(eligible.map(({n})=>n.id)),command) : undefined;
  const targetEnd = command.kind==='playhead' ? command.tick : command.kind==='latest' && eligible.length ? latest : undefined;
  for (const {hit,n} of eligible) {
    const at=hit.tick;
    const duration = command.kind==='legato' ? legato?.target.get(n.id) : command.kind==='fixed' ? command.ticks :
      command.kind==='scale' ? Math.round(n.duration*command.percent/100) : targetEnd! - at;
    if (duration===undefined) continue;
    if (!Number.isSafeInteger(duration) || duration<1)
      throw new Error(command.kind==='playhead' ? '播放头必须晚于每个起音。' : '存在不足 1 tick 的时值，请增大比例。');
    if (duration===n.duration) { unchanged++; continue; }
    if (at+duration>MAX_PROJECT_TICK || at+duration>hit.region.start+hit.region.length && duration>n.duration)
      throw new Error('延长后会越过片段末端，请缩短时值或先调整片段。');
    const channel = routes.get(hit.track.id);
    if (channel===undefined || changes.has(n.id)) throw new Error('音符来源不唯一，请重新选择。');
    channels.add(channel);
    changes.set(n.id,duration);
    if (duration>n.duration) longer++; else shorter++;
    delay ||= !!hit.track.delay?.enabled;
    implicitDrums ||= channel===9;
    if (releaseRows.length<5) releaseRows.push({track:hit.track.name,midi:n.midi,at,before:n.duration,after:duration});
  }
  if (changes.size) {
    const pedal = verifyReleases(p,timeline ?? releaseTimeline(p,channels),changes);
    if (legato?.counts.crossed) warnings.push(legato.counts.crossed+' 个音符会跨过未选的同音色起音，可能形成叠奏。');
    if (pedal) warnings.push('同通道有踏板，实际收音还取决于踏板。');
    if (delay) warnings.push('保留 Delay 设置，按时值生成的回声可能改变。');
    if (implicitDrums) warnings.push('有普通轨按顺序导出到 MIDI 通道 10，请核对打击乐路由。');
  }
  return {source:s,command:{...command},changes,releaseRows,longer,shorter,unchanged,drums,triggers,warnings,targetEnd,legato:legato?.counts};
}

/** Re-plan against the immutable source at the transaction boundary.
 * Only the raw duration fields change; even clipped-away pattern tails and
 * source MIDI note-on/off metadata keep their original identities and order. */
export function commitReleases(project:Project, plan:ReleasePlan, accepted=false) {
  const p=isDraft(project) ? current(project) : project, old=plan.source;
  if (p!==old.project) throw new Error('工程已变化，请重新打开时值编辑。');
  const source = openShapeSource(p,old.primary.id,old.ids,arrangementTrackVisibility(p,'').editable,old.roll);
  const checked = planReleases(source,plan.command);
  if (checked.changes.size!==plan.changes.size ||
      [...checked.changes].some(([id,value])=>plan.changes.get(id)!==value))
    throw new Error('收音目标已变化，请重新选择。');
  if (!checked.changes.size) return false;
  if (checked.warnings.length && !accepted) throw new Error('请先核对时值提示。');
  const affected = new Set(source.selected.map(h=>h.region.patternId));
  const patterns = p.patterns.map(pt=>{
    if (!affected.has(pt.id)) return pt;
    let changed=false;
    const notes=pt.notes.map(n=>{
      const duration=checked.changes.get(n.id);
      if (duration===undefined) return n;
      changed=true;
      return {...n,duration};
    });
    return changed ? {...pt,notes} : pt;
  });
  const next={...p,patterns};
  validateProject(next);
  assertNoteEditBudget(next);
  project.patterns=patterns;
  return true;
}
