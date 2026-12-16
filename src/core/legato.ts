import { MAX_PROJECT_TICK } from './expansion';
import { percussionKey } from './pitch-edit-safety';
import type { ReleaseHit } from './release-safety';

export interface LegatoCommand {
  kind:'legato'; next:'following'|'selected'; gap:number; reach:number; shorten:boolean;
}
export interface LegatoCounts {
  last:number; distant:number; sustained:number; crossed:number;
}

export function checkLegato(cmd: LegatoCommand) {
  if (!['following','selected'].includes(cmd.next) || typeof cmd.shorten !== 'boolean')
    throw new Error('请选择连奏参照范围。');
  if (!Number.isSafeInteger(cmd.reach) || cmd.reach<1 || cmd.reach>MAX_PROJECT_TICK)
    throw new Error('最大起音间距应为正整数 tick。');
  if (!Number.isSafeInteger(cmd.gap) || cmd.gap<0 || cmd.gap>=cmd.reach)
    throw new Error('留白应为非负整数 tick，且小于最大起音间距。');
}

interface Lane {
  following?:number; selected?:number;
  tick:number; selectedHere:boolean;
}
/** The input is the actual arrangement, sorted by onset. Walk backwards,
 * publishing each chord only after every note at that onset was considered.
 * This prevents chord members from turning into each other's successors.
 * Never use MIDI channel alone as a lane: different voices can share a bus. */
export function legatoTargets(hits: readonly ReleaseHit[], ids: ReadonlySet<string>, command: LegatoCommand) {
  const lanes = new Map<string,Lane>();
  const target = new Map<string,number>();
  const counts:LegatoCounts = {last:0,distant:0,sustained:0,crossed:0};
  let seen=0;
  for (let i=hits.length-1;i>=0;i--) {
    const {track,note:n,at}=hits[i];
    if (!n.duration || percussionKey(track,n)) continue;
    const key=JSON.stringify([track.id,n.instrumentId ?? track.instrumentId]);
    let lane=lanes.get(key);
    if (!lane) {
      lane={tick:at,selectedHere:false};
      lanes.set(key,lane);
    } else if (at!==lane.tick) {
      lane.following=lane.tick;
      if (lane.selectedHere) lane.selected=lane.tick;
      lane.tick=at; lane.selectedHere=false;
    }
    if (!ids.has(n.id)) continue;
    seen++;
    lane.selectedHere=true;
    const next=lane[command.next];
    if (next===undefined) { counts.last++; continue; }
    if (next-at>command.reach) { counts.distant++; continue; }
    const duration=next-at-command.gap;
    if (duration<1) throw new Error('留白不小于相邻起音间距，无法保留至少 1 tick。');
    if (!command.shorten && duration<n.duration) { counts.sustained++; continue; }
    if (duration>n.duration && lane.following!==undefined && at+duration>lane.following && next!==lane.following)
      counts.crossed++;
    target.set(n.id,duration);
  }
  if (seen!==ids.size) throw new Error('选中的连奏音符来源已变化，请重新选择。');
  return {target,counts};
}
