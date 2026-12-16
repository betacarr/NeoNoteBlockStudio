import { loopNoteCycles } from './expansion';
import { isMidiChannelEvent } from './midi-events';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import type { Note,Project,StoredMidiEvent,Track } from './types';

const percussion=new Set(['snare','hat','basedrum']);
export const percussionKey=(track:Track,note:Note)=>!!track.drumPresetId || track.midiChannel===9 || percussion.has(note.instrumentId ?? track.instrumentId);
export const pitchChannel=(t:Track,i:number)=>t.midiChannel ?? i%16;
export const pitchCapacityError='音符或事件过多，无法完整校验音高更改，请缩小选区或拆分工程。';

/** Keep channel messages in place. A key-specific message cannot be left
 * pointing at the old pitch. Nor can we safely rewrite it if another clip
 * uses the old key at that time. Detect this across all owners of the bus. */
export function inspectPitchMidi(p:Project, channels:Set<number>, routeByTrack:Map<string,number>) {
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  let visits=0,pitchBend=false,references=false;
  function check(items:StoredMidiEvent[] | undefined, channel?:number) {
    if (!items?.length) return;
    visits+=items.length;
    if (visits>2*MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
    for (const {event:e} of items) {
      if (e.type==='keySignature') references=true;
      if (e.type==='portPrefix' && e.port!==0) throw new Error('含非默认 MIDI 端口，无法安全判断同通道的音符和收音消息。');
      if (e.type==='sysEx' || e.type==='endSysEx') throw new Error('含系统专属消息，无法确定音高和打击乐路由。');
      if (!isMidiChannelEvent(e) || !channels.has(channel ?? e.channel)) continue;
      if (e.type==='noteAftertouch' || e.type==='noteOff' || e.type==='noteOn')
        throw new Error('同一通道有按键触后或独立收音消息，不能只改变音符音高。');
      if (e.type==='pitchBend') pitchBend=true;
    }
  }
  check(p.midi?.conductor);
  for (const r of p.regions) check(patterns.get(r.patternId)?.midiEvents,routeByTrack.get(r.trackId));
  return {pitchBend,references};
}

interface Attack {
  key:number; original:number; track:string; onset:number; end:number;
  occurrence:number; onOrder:number; offOrder:number; separateRelease:boolean;
}

/** Independent pitch edits may map two different pitches to one key. Group
 * by original MIDI key as well as output route: preserve existing unisons, but
 * reject newly merged overlapping voices. Include hidden and unselected clips
 * and use MIDI export ordering at every note-off / note-on seam. */
export function verifyPitchSeams(p:Project, affected:ReadonlySet<number>, target:(note:Note)=>number) {
  const channels=new Map(p.tracks.map((t,i)=>[t.id,t.drumPresetId ? -1 : pitchChannel(t,i)]));
  const sources=new Map(p.tracks.map(t=>[t.id,p.midi ? t.sourceMidiTrack : undefined]));
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  const events:Attack[]=[];
  let visits=0;
  for (const r of p.regions) {
    const channel=channels.get(r.trackId)!;
    if (!affected.has(channel)) continue;
    const pt=patterns.get(r.patternId)!;
    visits+=pt.notes.length;
    if (visits>2*MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
    for (const n of pt.notes) {
      if (n.velocity<=0) continue;
      const pitch=target(n);
      const local=n.tick-r.offset, src=sources.get(r.trackId), off=n.midiSource?.offSourceTrack;
      const {first,last}=r.loop ? loopNoteCycles(n.tick,pt.length,r.offset,r.length) :
        {first:0,last:local>=0 && local<r.length ? 0 : -1};
      if (events.length+last-first+1>2*MAX_ROLL_OCCURRENCES) throw new Error(pitchCapacityError);
      for (let cycle=first;cycle<=last;cycle++) {
        const onset=r.start+local+cycle*pt.length;
        events.push({key:channel*128+pitch, original:n.midi, track:r.trackId,
          onset,end:onset+n.duration,occurrence:onset-n.tick,
          onOrder:n.midiSource?.onOrder ?? 1e12,
          offOrder:n.midiSource?.offOrder ?? (n.duration ? -1e9 : 1e12+1),
          // The MIDI importer records an offSourceTrack even for ordinary
          // same-stream note-offs. Export routes only a *different* source away.
          separateRelease:src!==undefined && off!==undefined && src!==off});
      }
    }
  }
  const active=new Map<number,Map<number,Attack>>();
  for (const e of events.sort((a,b)=>a.onset-b.onset)) {
    let sameKey=active.get(e.key);
    if (!sameKey) { sameKey=new Map(); active.set(e.key,sameKey); }
    for (const other of sameKey.values()) {
      if (other.original===e.original) continue;
      if (other.end>e.onset || other.end===e.onset &&
          (other.separateRelease || other.track!==e.track || other.onset===other.end ||
           other.occurrence>e.occurrence || other.occurrence===e.occurrence && other.offOrder>=e.onOrder)) {
        throw new Error(`音高改变后同通道同音重叠，或收音次序不明（通道 ${Math.floor(e.key/128)+1}，MIDI ${e.key%128}，tick ${e.onset}）。请调整选区或目标音高。`);
      }
    }
    const prior=sameKey.get(e.original);
    if (!prior || e.end>prior.end) sameKey.set(e.original,e);
    else if (e.end===prior.end) {
      prior.separateRelease ||= prior.track!==e.track || e.separateRelease;
      prior.onset=Math.max(e.onset,prior.onset);
      if (e.occurrence>prior.occurrence || e.occurrence===prior.occurrence && e.offOrder>prior.offOrder) {
        prior.occurrence=e.occurrence; prior.offOrder=e.offOrder;
      }
    }
  }
}
