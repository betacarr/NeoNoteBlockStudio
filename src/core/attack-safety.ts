import { MAX_PROJECT_TICK } from './expansion';
import { attackMessageDescription, describeAttackMessage, messageTrackName, scanAttackMessages } from './attack-messages';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { flattenNotes, renderNoteEvents } from './project';
import type { Project } from './types';

const safeTick=(n:number)=>Number.isSafeInteger(n) && n>=0 && n<=MAX_PROJECT_TICK;
export class MidiTimingBlocked extends Error {
  readonly first:number;
  constructor(message:string,first:number) {super(message);this.first=first;}
}
interface Targets { rows:ReadonlySet<string>;first:number;operation:'repeat'|'retime' }
interface EventWindow {
  voice:string; owner:string; pitch:number; start:number; end:number; occurrence:number;
  on:number; off:number; added:boolean; rerouted:boolean;
}

/** Include folded and filtered rows on the same output channel. Pre-existing
 * unisons are never rejected just because they exist elsewhere in the song. */
export function verifyEditedAttacks(p:Project,plan:Targets,created:ReadonlySet<string>) {
  const repeat=plan.operation==='repeat';
  const conflict=repeat ? '副本与同通道同音重叠，或同刻收音顺序不明确。请留出空隙或换一个重复间距。' :
    '变换后同通道同音重叠，或同刻收音顺序不明确。请先留出空隙。';
  const capacity=repeat ? '一次最多在卷帘中保留 25 万个音符，请缩小选区或减少份数。' :
    '相关事件过多，无法完整核对发声，请先拆分工程。';
  const issue='同通道含动态 MIDI 控制、独立收音或路由，不能只'+(repeat?'重复':'移动')+'音符。';
  const {mapped,channels,routes,touched,indices}=scanAttackMessages(p,plan.rows,plan.first,capacity,entry=>{
    if (entry.blocked) throw new MidiTimingBlocked(issue+' '+attackMessageDescription(describeAttackMessage(entry)),plan.first);
  });
  function owner(id:string) {
    const i=indices.get(id)!;
    return messageTrackName(p.tracks[i],i);
  }
  const events=mapped.size || p.tracks.some(t=>t.delay?.enabled || t.drumPresetId)
    ? renderNoteEvents(p,true).notes : flattenNotes(p,true);
  if (events.length>2*MAX_ROLL_OCCURRENCES) throw new Error(capacity);
  const windows:EventWindow[]=[];
  for (const n of events) {
    const drum=mapped.has(n.trackId), channel=channels.get(n.trackId);
    if (!drum && (n.delaySource || channel===undefined || !touched.has(channel))) continue;
    if (n.velocity<=0) continue;
    const added=created.has(n.drumSource?.noteId ?? n.id);
    const start=Math.round(n.absoluteTick),duration=Math.max(0,Math.round(n.duration)),end=start+duration;
    const route=routes.get(n.trackId),off=n.midiSource?.offSourceTrack;
    const rerouted=route!==undefined && off!==undefined && off!==route;
    if (added && rerouted) throw new Error(issue+' '+owner(n.trackId)+' · MIDI '+n.midi+' · tick '+start+
      '，起音和收音来自不同的 MIDI 源轨。');
    if (added && (!safeTick(start) || !safeTick(end))) throw new Error(repeat?'副本尾音超出工程范围。':'变换后音符超出工程范围。');
    windows.push({voice:JSON.stringify(drum?[n.trackId,n.effectiveInstrument,n.midi]:[channel,n.midi]),
      owner:n.trackId,pitch:n.midi,start,end,added,rerouted,occurrence:drum?0:n.absoluteTick-n.tick,
      on:n.midiSource?.onOrder ?? 1e12,off:n.midiSource?.offOrder ?? (duration ? -1e9 : 1e12+1)});
  }
  const existing=new Map<string,EventWindow>(), inserted=new Map<string,EventWindow>();
  function checkTail(prev:EventWindow|undefined,next:EventWindow) {
    if (prev && (prev.end>next.start || prev.end===next.start &&
          (prev.rerouted || prev.owner!==next.owner || prev.start===prev.end ||
           prev.occurrence>next.occurrence || prev.occurrence===next.occurrence && prev.off>=next.on))) {
      const channel=channels.get(next.owner);
      const voices=owner(prev.owner)+(prev.owner===next.owner?'':' 和 '+owner(next.owner));
      throw new Error(conflict+' MIDI '+next.pitch+' / tick '+next.start+' · '+voices+
        (channel===undefined?' · 鼓组映射':' · 通道 '+(channel+1))+' · 前音收音 tick '+prev.end);
    }
  }
  for (const e of windows.sort((a,b)=>a.start-b.start)) {
    checkTail(inserted.get(e.voice),e);
    if (e.added) checkTail(existing.get(e.voice),e);
    const group=e.added?inserted:existing, prev=group.get(e.voice);
    if (!prev || prev.end<e.end) group.set(e.voice,e);
    else if (prev.end===e.end) {
      prev.rerouted ||= e.rerouted || prev.owner!==e.owner;
      prev.start=Math.max(prev.start,e.start);
      if (prev.occurrence<e.occurrence || prev.occurrence===e.occurrence && prev.off<e.off) {
        prev.occurrence=e.occurrence;prev.off=e.off;
      }
    }
  }
}
