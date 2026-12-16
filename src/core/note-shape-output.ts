import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { commitNoteShape, openShapeSource, planNoteShape, type ShapePlan } from './note-shape';
import { percussionKey, pitchChannel } from './pitch-edit-safety';
import { releaseTimeline, verifyTrimmedReleases } from './release-safety';
import type { Project } from './types';

/** Voice identity is local to the editor. MIDI key ownership is global:
 * an off on a shared bus can release a different part. Only the former
 * determines what to edit; only the latter determines whether it is safe. */
export function reviewShapeOutput(plan: ShapePlan): string[] {
  if (plan.command.kind !== 'trim' || !plan.changes.size) return [];
  const s=plan.source, p=s.project;
  const routes=new Map(p.tracks.map((track,i)=>[track.id,pitchChannel(track,i)]));
  const changes=new Map<string,number>(), channels=new Set<number>();
  let percussion=false, delay=false;
  for (const hit of s.selected) {
    const duration=plan.changes.get(hit.note.id);
    if (duration===undefined) continue;
    const n=s.roll?.byId.get(hit.note.id)?.original ?? hit.note;
    const channel=routes.get(hit.track.id);
    if (channel===undefined || changes.has(n.id)) throw new Error('音符来源不唯一，请重新选择。');
    changes.set(n.id,duration);
    channels.add(channel);
    percussion ||= channel===9 || percussionKey(hit.track,n);
    delay ||= !!hit.track.delay?.enabled;
  }
  if (changes.size!==plan.changes.size) throw new Error('修剪选区已变化，请重新选择。');
  const pedal=verifyTrimmedReleases(p,releaseTimeline(p,channels),changes);
  const warnings: string[]=[];
  if (pedal) warnings.push('同通道有踏板，实际收音还取决于踏板。');
  if (delay) warnings.push('保留 Delay 设置，按时值生成的回声可能改变。');
  if (percussion) warnings.push('含打击乐或 MIDI 通道 10，采样不一定响应收音。');
  return warnings;
}

/** Recompute just before committing. Never hand the pattern writer an
 * unverified list of durations or dynamic levels from an earlier preview. */
export function commitOutputShape(project:Project, plan:ShapePlan, accepted=false) {
  if (plan.command.kind!=='trim' && plan.command.kind!=='dynamics') return commitNoteShape(project,plan);
  const p=isDraft(project)?current(project):project, s=plan.source;
  if (p!==s.project) throw new Error('工程已变化，请重新选择音符。');
  const source=openShapeSource(p,s.primary.id,s.ids,arrangementTrackVisibility(p).editable,s.roll);
  const checked=planNoteShape(source,plan.command);
  if (checked.changes.size!==plan.changes.size ||
      [...checked.changes].some(([id,value])=>plan.changes.get(id)!==value))
    throw new Error((plan.command.kind==='trim'?'修剪':'力度')+'目标已变化，请重新选择。');
  if (reviewShapeOutput(checked).length && !accepted) throw new Error('请先核对同音修剪提示。');
  return commitNoteShape(project,checked);
}
