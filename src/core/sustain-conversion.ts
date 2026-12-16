import { current, isDraft } from 'immer';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { MAX_PROJECT_TICK } from './expansion';
import { assertNoteEditBudget } from './note-edit';
import { openShapeSource, type ShapeSource } from './note-shape';
import { percussionKey } from './pitch-edit-safety';
import { validateProject } from './project';
import { verifyReleases } from './release-safety';
import { inspectSustain, type PedalSpan, type SustainReport } from './sustain';
import type { Project } from './types';

export interface SustainPlan {
  source:ShapeSource;
  changes:ReadonlyMap<string,number>;
  pedalEvents:ReadonlySet<string>;
}
const edge=(channel:number,midi:number,at:number)=>channel+':'+midi+':'+at;

/** A pair of damper events is channel-wide; a selected note is not.
 * Remove a pair only after proving that every release it holds belongs
 * to the same editable source and all affected notes will be extended. */
export function planSustain(r:SustainReport):SustainPlan {
  const {source:s}=r,p=s.project;
  if (!r.held.length) throw new Error('选区没有可转换的踏板延音。');
  if (r.uncertain.size) throw new Error('请先排除同刻收放或其它保持控制的歧义。');
  if (r.incomplete) throw new Error('缺少松踏板事件，本次不转换。');
  if (r.others) throw new Error('请选全这些踏板段中受影响的音符，再一起转换。');
  if (r.collisions) throw new Error('松踏板前有同键重触，本次不转换。');
  const changes=new Map<string,number>(),pedalEvents=new Set<string>();
  const channels=new Set<number>(),patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  const ends=new Map<string,NonNullable<PedalSpan['up']>>();
  for (const span of r.spans) {
    const {channel,down,up}=span;
    if (!up || !down.owner || up.owner!==down.owner)
      throw new Error('踏板消息不属于同一独立片段，无法安全移除。');
    if (down.value!==127 || up.value!==0)
      throw new Error('只转换 127 踩下、0 松开的踏板，保留半踏和其它连续力度。');
    if (span.repeated || r.sharedEdges[channel].has(down.at) || r.sharedEdges[channel].has(up.at))
      throw new Error('踏板有重复踩下或同刻切换，无法安全拆分。');
    channels.add(channel);
    pedalEvents.add(down.stored.id);pedalEvents.add(up.stored.id);
  }
  if (pedalEvents.size!==r.spans.length*2) throw new Error('踏板来源不唯一。');
  for (const k of r.line.rawKeys)
    if (channels.has(Math.floor(k/128))) throw new Error('有原始 MIDI 起音或收音未能配对，请保留踏板。');
  for (const {hit,span} of r.held) {
    const {channel,track,region,note:n}=hit, up=span.up!;
    if (span.down.owner!==region || region.offset!==0 || region.loop ||
        region.length!==patterns.get(region.patternId)?.length)
      throw new Error('只转换踏板与音符同属一个未裁剪的独立完整片段。');
    if (!n.duration || channel===9 || percussionKey(track,n) || track.delay?.enabled)
      throw new Error('不转换零时值、打击乐、MIDI 通道 10 或已开启 Delay 的延音。');
    const duration=up.at-hit.at;
    if (changes.has(n.id) || !Number.isSafeInteger(duration) || duration<=n.duration ||
        up.at>MAX_PROJECT_TICK || up.at>region.start+region.length)
      throw new Error('延音超出片段范围或音符来源不唯一。');
    changes.set(n.id,duration);
    ends.set(edge(channel,n.midi,up.at),up);
  }

  // A following same-key attack exactly on pedal-up needs both the old
  // pedal and the new note-off to precede it. Cross-stream order is unknown.
  for (const hit of r.line.hits) {
    const up=ends.get(edge(hit.channel,hit.note.midi,hit.at));
    if (up && (up.owner!==hit.region || up.order>=(hit.note.midiSource?.onOrder ?? 1e12)))
      throw new Error('下一同键起音与松踏板同刻，无法确认松开在前。');
  }
  // The removed CC64 pair is the only permitted control within the
  // extended interval. Other captured messages remain unmodified.
  verifyReleases(p,{...r.line,controls:r.otherControls},changes);
  return {source:s,changes,pedalEvents};
}

export function commitSustain(project:Project,plan:SustainPlan,confirmed=false) {
  if (!confirmed) throw new Error('请先确认移除对应的踏板消息。');
  const p=isDraft(project)?current(project):project,s=plan.source;
  if (p!==s.project) throw new Error('工程已变化，请重新检查踏板。');
  const source=openShapeSource(p,s.primary.id,s.ids,arrangementTrackVisibility(p).editable,s.roll);
  const {changes,pedalEvents}=planSustain(inspectSustain(source));
  if (changes.size!==plan.changes.size || [...changes].some(([id,d])=>plan.changes.get(id)!==d) ||
      pedalEvents.size!==plan.pedalEvents.size || [...pedalEvents].some(id=>!plan.pedalEvents.has(id)))
    throw new Error('踏板或音符已变化，请重新核对。');

  let edited=0,removed=0;
  const patterns=p.patterns.map(pt=>{
    if (!pt.midiEvents?.some(e=>pedalEvents.has(e.id))) return pt;
    const midiEvents=pt.midiEvents.filter(e=>!pedalEvents.has(e.id));
    removed+=pt.midiEvents.length-midiEvents.length;
    const notes=pt.notes.map(n=>{
      const duration=changes.get(n.id);
      if (duration===undefined) return n;
      edited++;
      return {...n,duration};
    });
    return {...pt,notes,midiEvents};
  });
  if (edited!==changes.size || removed!==pedalEvents.size) throw new Error('踏板与音符不对应，本次未写入。');
  const next={...p,patterns};
  validateProject(next);
  assertNoteEditBudget(next);
  project.patterns=patterns;
}
