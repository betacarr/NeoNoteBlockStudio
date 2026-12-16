import { loopNoteCycles, messageCycles } from './expansion';
import { isMidiChannelEvent } from './midi-events';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import { pitchChannel } from './pitch-edit-safety';
import type { Note, Project, Region, StoredMidiEvent, Track } from './types';

export interface ReleaseHit {
  track: Track; region: Region; note: Note; channel: number; at: number;
}
export interface ReleaseTimeline {
  hits: ReleaseHit[];
  controls: number[][];
  setup?: Map<number,{owner?:Region;order:number}>[];
  pedals: Set<number>;
  rawKeys: Set<number>;
}
const limit = MAX_ROLL_OCCURRENCES * 2;
const unsafeSize = '无法在安全限额内核对全部同通道事件，请先拆分工程。';

/** Mirror MIDI export, not just the editor viewport. Muted tracks, aliases,
 * cropped patterns, loops and other MIDI tracks on our channels all matter.
 * Mapped drums are rendered separately to channels not occupied here. */
export function releaseTimeline(p: Project, channels: ReadonlySet<number>, checkAttack=false,
    observeControl?:(channel:number, at:number, stored:StoredMidiEvent, owner?:Region)=>void): ReleaseTimeline {
  const tracks = new Map(p.tracks.map((track,i) => [track.id, {track,channel:pitchChannel(track,i)}]));
  const patterns = new Map(p.patterns.map(pt => [pt.id,pt]));
  const hits: ReleaseHit[] = [], controls: number[][] = Array.from({length:16}, () => []);
  const pedals = new Set<number>(), rawKeys = new Set<number>();
  const setup=checkAttack ? Array.from({length:16},()=>new Map<number,{owner?:Region;order:number}>()) : undefined;
  let visits = 0;
  function count(n: number) {
    visits += n;
    if (!Number.isSafeInteger(visits) || visits > limit) throw new Error(unsafeSize);
  }
  function event(stored: StoredMidiEvent, r?: Region, period = 1, route?: number) {
    const e = stored.event;
    const local = stored.tick - (r?.offset ?? 0);
    const {first,last} = r?.loop ? messageCycles(stored.tick,period,r.offset,r.length,!!r.midiEndExclusive)
      : {first:0,last:r && (local < 0 || local > r.length || local === r.length && r.midiEndExclusive) ? -1 : 0};
    if (first > last) return;
    if (e.type === 'sysEx' || e.type === 'endSysEx' || e.type === 'portPrefix')
      throw new Error('存在 MIDI 系统消息或端口切换，无法核对收音路由。');
    if (!isMidiChannelEvent(e)) return;
    const channel = route ?? e.channel;
    if (!channels.has(channel)) return;
    if (e.type === 'noteOn' || e.type === 'noteOff') {
      rawKeys.add(channel * 128 + e.noteNumber);
      return;
    }
    if (e.type === 'controller' && [64,66,69].includes(e.controllerType)) pedals.add(channel);
    count(last-first+1);
    for (let cycle=first; cycle<=last; cycle++) {
      const tick=(r?.start ?? 0)+local+cycle*period;
      controls[channel].push(tick);
      observeControl?.(channel,tick,stored,r);
      if (setup) {
        const prior=setup[channel].get(tick);
        const known=e.type==='controller'||e.type==='programChange'||e.type==='pitchBend';
        const owner=known && (!prior || prior.owner===r) ? r : undefined;
        setup[channel].set(tick,{owner,order:Math.max(prior?.order ?? -1,stored.order)});
      }
    }
  }
  count(p.midi?.conductor.length ?? 0);
  for (const stored of p.midi?.conductor ?? []) event(stored);
  for (const region of p.regions) {
    const {track,channel} = tracks.get(region.trackId)!, pt = patterns.get(region.patternId)!;
    if (track.drumPresetId) continue;
    const period = Math.max(1,pt.length);
    count(pt.midiEvents?.length ?? 0);
    for (const stored of pt.midiEvents ?? []) event(stored,region,period,channel);
    if (!channels.has(channel)) continue;
    count(pt.notes.length);
    for (const note of pt.notes) {
      if (!note.velocity) continue;
      const local = note.tick-region.offset;
      const {first,last} = region.loop ? loopNoteCycles(note.tick,period,region.offset,region.length)
        : {first:0,last:local >= 0 && local < region.length ? 0 : -1};
      if (last-first+1 > limit-hits.length) throw new Error(unsafeSize);
      for (let cycle=first; cycle<=last; cycle++)
        hits.push({track,region,note,channel,at:region.start+local+period*cycle});
    }
  }
  hits.sort((a,b) => a.at-b.at);
  for (const row of controls) row.sort((a,b) => a-b);
  return {hits,controls,pedals,rawKeys,setup};
}

function touchesControl(row: number[], left: number, right: number) {
  let lo=0, hi=row.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (row[mid]<left) lo=mid+1; else hi=mid;
  }
  return lo<row.length && row[lo]<=right;
}

interface Tail { hit: ReleaseHit; end: number; moved: boolean }
function offBeforeOn(a: ReleaseHit, b: ReleaseHit) {
  if (a.track.id !== b.track.id) return false;
  const diff = (a.at-a.note.tick) - (b.at-b.note.tick);
  return diff<0 || diff===0 && (a.note.midiSource?.offOrder ?? -1e9)<(b.note.midiSource?.onOrder ?? 1e12);
}

/** Releasing a pitch early can release a *different* held note. Require an
 * unambiguous old AND new interval. A moved end touching an attack is allowed
 * only with the proven note-off → note-on order of encodeTrack. */
export function verifyReleases(project: Project, line: ReleaseTimeline, changes: ReadonlyMap<string,number>) {
  return verifyIntervals(project,line,changes,false);
}

/** The dedicated overlap-repair tool is meant to remove an existing
 * collision. It can shorten only, and must leave every edited interval
 * unambiguous across the entire output bus. All other editors retain the
 * original stronger constraint on both old and new intervals. */
export function verifyTrimmedReleases(project: Project, line: ReleaseTimeline, changes: ReadonlyMap<string,number>) {
  return verifyIntervals(project,line,changes,true);
}

function verifyIntervals(project: Project, line: ReleaseTimeline, changes: ReadonlyMap<string,number>, repair:boolean) {
  const occupied = new Map<number,Tail>(), moved = new Map<number,Tail>();
  let pedal = false, seen = 0;
  for (const hit of line.hits) {
    const {track,channel,note:n,at} = hit;
    const key = channel*128+n.midi, value = changes.get(n.id);
    const oldEnd = at+n.duration, end = at+(value ?? n.duration);
    if (value !== undefined) {
      seen++;
      if (repair && (!Number.isSafeInteger(value) || value<1 || value>=n.duration))
        throw new Error('修剪只能缩短已重叠的音符。');
      if (line.rawKeys.has(key) || (project.midi && track.sourceMidiTrack !== undefined &&
        n.midiSource?.offSourceTrack !== undefined && n.midiSource.offSourceTrack !== track.sourceMidiTrack))
        throw new Error('有原始同音 MIDI 或跨轨收音，无法保证其它声部不受影响。');
      // Re-attack edits change more than a release: the entire interval
      // must retain a stable program/expression, including its first tick.
      const atStart=line.setup?.[channel].get(at);
      const prepared=atStart && atStart.owner===hit.region && atStart.order<(n.midiSource?.onOrder ?? 1e12);
      const from=line.setup ? at+(prepared ? 1 : 0) : Math.min(oldEnd,end);
      if (touchesControl(line.controls[channel],from,Math.max(oldEnd,end)))
        throw new Error('收音会碰到同通道控制、弯音或音色切换，请调整目标或缩小选区。');
      pedal ||= line.pedals.has(channel);
    }
    const prev = (value !== undefined ? occupied : moved).get(key);
    if (prev && (prev.end>at || (prev.end===at && prev.moved && !offBeforeOn(prev.hit,hit))))
      throw new Error(repair ?
        '修剪后仍有同通道同音重叠或收音顺序不明（通道 '+(channel+1)+' · MIDI '+n.midi+' · tick '+at+'）。请检查卷帘外的片段、缩小选区或增大留白。' :
        '同通道同音重叠或收音次序不明，请先修剪同音，或预留至少 1 tick。');
    // A zero-length trigger at the same onset is not a harmless gap.
    const tail = {hit,end:Math.max(at+1,repair?end:Math.max(oldEnd,end)),moved:value !== undefined};
    if (tail.end>(occupied.get(key)?.end ?? -1)) occupied.set(key,tail);
    if (tail.moved) moved.set(key,tail);
  }
  if (seen !== changes.size) throw new Error('音符来源不唯一，请重新选择。');
  return pedal;
}
