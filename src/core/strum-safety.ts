import { loopNoteCycles, messageCycles } from './expansion';
import { isMidiChannelEvent } from './midi-events';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import type { Note, Project, Region, StoredMidiEvent, Track } from './types';

export const strumLane=(t:Track,n:Note)=>JSON.stringify([t.id,n.instrumentId ?? t.instrumentId]);
interface Hit {
  channel:number; lane:string; region:Region; note:Note;
  at:number; next:number; end:number; origin:number;
}
interface Control { tick:number; owner?:Region; order:number; setup:boolean }
const limit=MAX_ROLL_OCCURRENCES*2;
const tooMany='无法在安全限额内核对全部同通道事件，请先缩小工程。';

/** A note moved past the next note-on, PC, sustain transition or note-off
 * changes the musical result even when the moved note itself still fits.
 * Inspect the *exported* channels, including crops, off-screen tracks and
 * repetitions outside the current piano roll. No event is silently dropped. */
export function verifyStrum(p:Project, delays:ReadonlyMap<string,number>, channels:Set<number>, holdEnd:boolean) {
  const tracks=new Map(p.tracks.map((t,i)=>[t.id,{t,channel:t.midiChannel ?? i%16}]));
  const patterns=new Map(p.patterns.map(pattern=>[pattern.id,pattern]));
  const hits:Hit[]=[], controls=Array.from({length:16},()=>new Map<number,Control>());
  let visits=0;
  function control(entry:StoredMidiEvent, r?:Region, period=1, route?:number) {
    const e=entry.event;
    if (e.type==='sysEx'||e.type==='endSysEx'||e.type==='portPrefix')
      throw new Error('有 MIDI 系统专属消息或端口切换，无法确认扫弦后的路由。');
    if (!isMidiChannelEvent(e)) return;
    const c=route ?? e.channel;
    if (!channels.has(c)) return;
    const local=entry.tick-(r?.offset ?? 0);
    const {first,last}=r?.loop ? messageCycles(entry.tick,period,r.offset,r.length,!!r.midiEndExclusive)
      : {first:0,last:r && (local<0 || local>r.length || local===r.length && r.midiEndExclusive) ? -1 : 0};
    visits+=Math.max(0,last-first+1);
    if (visits>limit) throw new Error(tooMany);
    for (let i=first;i<=last;i++) {
      const tick=(r?.start ?? 0)+local+i*period, row=controls[c], prior=row.get(tick);
      // Only same-clip controller setup known to precede the old attack is safe.
      row.set(tick,{tick,owner:!prior || prior.owner===r?r:undefined,order:Math.max(prior?.order ?? 0,entry.order),
        setup:(!prior || prior.setup) && (e.type==='programChange'||e.type==='controller'||e.type==='pitchBend')});
    }
  }
  if ((p.midi?.conductor.length ?? 0)>limit) throw new Error(tooMany);
  for (const e of p.midi?.conductor ?? []) control(e);
  for (const r of p.regions) {
    const {t,channel}=tracks.get(r.trackId)!,pt=patterns.get(r.patternId)!;
    visits+=pt.midiEvents?.length ?? 0;
    if (visits>limit) throw new Error(tooMany);
    for (const e of pt.midiEvents ?? []) control(e,r,pt.length,channel);
    if (!channels.has(channel)) continue;
    visits+=pt.notes.length;
    if (visits>limit) throw new Error(tooMany);
    for (const n of pt.notes) {
      if (n.velocity<=0) continue;
      const local=n.tick-r.offset, delay=delays.get(n.id) ?? 0;
      const {first,last}=r.loop ? loopNoteCycles(n.tick,pt.length,r.offset,r.length)
        : {first:0,last:local>=0 && local<r.length ? 0 : -1};
      if (hits.length+last-first+1>limit) throw new Error(tooMany);
      const lane=strumLane(t,n);
      for (let i=first;i<=last;i++) {
        const at=r.start+local+i*pt.length, next=at+delay, end=(holdEnd?at:next)+n.duration;
        if (delay) {
          if (next>=r.start+r.length || n.tick+delay>=pt.length)
            throw new Error('扫弦起音会越过片段边界，请缩短间隔或延长片段。');
          if (holdEnd && end<=next)
            throw new Error('延迟超过原时值，请改用「保留时值」或缩短间隔。');
          if (!holdEnd && end>r.start+r.length)
            throw new Error('尾音会越过片段边界，请改用「固定收音」或缩短间隔。');
        }
        hits.push({at,next,end,origin:at-n.tick,lane,channel,region:r,note:n});
      }
    }
  }
  const orders=controls.map(row=>[...row.values()].sort((a,b)=>a.tick-b.tick));
  const busy=new Map<string,Hit>(), pitches=new Map<number,{last:Hit; any:Hit; moved?:Hit}>();
  for (const h of hits.sort((a,b)=>a.at-b.at)) {
    const {at,next,channel,lane,region:r,note:n}=h, moving=at!==next;
    const stroke=busy.get(lane);
    if (stroke && stroke.at<at && stroke.next>=at)
      throw new Error('扫弦会盖过同轨同音色的下一次起音，请缩短间隔。');
    if (moving) {
      if (!stroke || stroke.next<next) busy.set(lane,h);
      const row=orders[channel];
      let lo=0,hi=row.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (row[mid].tick<at) lo=mid+1; else hi=mid;
      }
      const setup=row[lo];
      if (setup && setup.tick===at && setup.owner===r && setup.setup && setup.order<(n.midiSource?.onOrder ?? 1e12)) lo++;
      if (lo<row.length && row[lo].tick<=h.end)
        throw new Error('同一通道有可能改变发声的 MIDI 消息，请避开控制、弯音或收音位置。');
    }
    const key=channel*128+n.midi, prior=pitches.get(key);
    if (prior) {
      if (prior.last.at===at && prior.last.next!==next)
        throw new Error('同刻同通道的叠音不能分开移动，请把同音叠层一起选中。');
      const other=moving?prior.any:prior.moved;
      // Unisons that move together remain one attack. Other same-key
      // releases at the seam must sort before the new note-on in the SMF.
      if (other && other.at!==at && (other.end>next || other.end===next &&
        (other.region.trackId!==r.trackId || other.end===other.next || other.note.midiSource?.offSourceTrack!==undefined ||
         other.origin>h.origin || other.origin===h.origin && (other.note.midiSource?.offOrder ?? -1e9)>=(n.midiSource?.onOrder ?? 1e12))))
        throw new Error('扫弦后同通道同音重叠或收音次序不明，请缩短间隔或固定收音。');
    }
    pitches.set(key,{last:h,any:latest(prior?.any,h),moved:moving ? latest(prior?.moved,h) : prior?.moved});
  }
}

function latest(a:Hit|undefined,b:Hit):Hit {
  if (!a || a.end!==b.end) return !a || a.end<b.end?b:a;
  // Equal-end unisons: retain the strictest release for the next seam.
  const uncertain=(h:Hit)=>h.next===h.end || h.note.midiSource?.offSourceTrack!==undefined;
  if (uncertain(a)!==uncertain(b)) return uncertain(a)?a:b;
  if (a.region.trackId!==b.region.trackId) return {...b,origin:Infinity};
  if (a.origin!==b.origin) return a.origin>b.origin?a:b;
  return (a.note.midiSource?.offOrder ?? -1e9)>(b.note.midiSource?.offOrder ?? -1e9)?a:b;
}
