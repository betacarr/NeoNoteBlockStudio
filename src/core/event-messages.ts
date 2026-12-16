import { scanAttackMessages, describeAttackMessage, type AttackMessage, type MessageKind } from './attack-messages';
import { checkedSelection, type NoteScopeSource } from './note-filter';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';

/** Inspect without duplicating long loops, mutating hidden tracks, or retaining
 * SysEx data and text. A tick supplied by a blocked edit may precede the
 * original attack, so an earlier program change then ceases to be static. */
export function inspectEventMessages(source:NoteScopeSource,ids:ReadonlySet<string>,limit?:number) {
  const checked=checkedSelection(source,ids);
  if (!checked.size) throw new Error('请先在事件表选中音符。');
  const owners=new Set<string>();
  let first=Infinity;
  for (const h of source.hits) if (checked.has(h.note.id)) {
    first=Math.min(first,h.tick); owners.add(h.track.id);
  }
  if (limit!==undefined) {
    if (!Number.isSafeInteger(limit) || limit<0 || limit>first) throw new Error('检查起点无效，请返回重新选择。');
    first=limit;
  }
  const rows:AttackMessage[]=[],kinds=new Set<MessageKind>();
  let blocked=0,cropped=0;
  const capacity='事件过多，无法完整核对。请减少所选通道或分段检查。';
  const {touched,mapped}=scanAttackMessages(source.project,owners,first,capacity,entry=>{
    if (rows.length>=MAX_ROLL_OCCURRENCES) throw new Error(capacity);
    const row=describeAttackMessage(entry);
    rows.push(row);kinds.add(row.kind);
    if (row.blocked) blocked++;
    if (!row.occurrences) cropped++;
  });
  rows.sort((a,b)=>(a.tick??Number.MAX_SAFE_INTEGER)-(b.tick??Number.MAX_SAFE_INTEGER) || (a.channel??-1)-(b.channel??-1) || a.sourceTick-b.sourceTick);
  return {rows,kinds,blocked,cropped,first,mapped:mapped.size,channels:[...touched].sort((a,b)=>a-b)};
}
export type EventMessageReport=ReturnType<typeof inspectEventMessages>;
export function filterMessages({rows}:EventMessageReport,kind:'all'|MessageKind,channel:number|'all',blocked:boolean) {
  return rows.filter(r=>(!blocked || r.blocked) && (kind==='all' || r.kind===kind) &&
    (channel==='all' || r.channel===channel || channel===-1 && r.channel===undefined));
}
