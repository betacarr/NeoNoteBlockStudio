import { loopNoteCycles, MAX_PROJECT_TICK } from './expansion';
import { createMeterMap } from './meter';
import type { MultiRoll } from './multi-roll';
import { createTempoMap } from './time';
import { MIN_PLAYBACK_LOOP_SECONDS, type CycleRange } from './transport';
import type { Note, Project, Region } from './types';

export type LocatorSelection =
  | { kind:'clips'; regions:ReadonlySet<string>; audio:ReadonlySet<string> }
  | { kind:'notes'; primaryId:string; ids:ReadonlySet<string>; roll?:MultiRoll };
export type LocatorFit = 'exact'|'bars';

/** One-shot playback locators. Never edit, split or duplicate the source.
 * An occurrence in a multi-roll has a specific cycle in the arrangement;
 * a raw note in the source editor does not identify a particular repeat. */
export function selectionLocators(p:Project, selection:LocatorSelection, fit:LocatorFit,
    visible:ReadonlySet<string>):CycleRange {
  if (fit!=='exact' && fit!=='bars') throw new Error('请选择选区边界或所在小节。');
  let start=Infinity,end=-Infinity,found=0;
  const timing=createTempoMap(p);
  function add(trackId:string,left:number,right:number) {
    if (!visible.has(trackId)) throw new Error('选区含隐藏或折叠的轨道，请重新选择。');
    if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || left<0 || left>=right ||
        right>MAX_PROJECT_TICK) throw new Error('选区时间超出工程范围。');
    start=Math.min(start,left);end=Math.max(end,right);found++;
  }
  if (selection.kind==='clips') {
    if (!selection.audio.size && !selection.regions.size) throw new Error('请先在编曲区选择片段。');
    for (const r of p.regions) if (selection.regions.has(r.id)) add(r.trackId,r.start,r.start+r.length);
    for (const clip of p.audioClips ?? []) if (selection.audio.has(clip.id)) {
      // Duration is sourced in seconds, not beats or file-offset seconds.
      const right=Math.round(timing.musicalTick(clip.durationSeconds,clip.start));
      add(clip.trackId,clip.start,Math.max(clip.start+1,right));
    }
    if (found!==selection.audio.size+selection.regions.size) throw new Error('片段选区已变化，请重新选择。');
  } else {
    const {ids,roll,primaryId}=selection;
    if (!ids.size) throw new Error('请先在钢琴卷帘选择音符；要按片段循环，请切回编曲区。');
    if (roll?.problem) throw new Error(roll.problem);
    const primary=p.regions.find(r=>r.id===primaryId);
    const pattern=p.patterns.find(pt=>pt.id===primary?.patternId);
    if (!primary || !pattern || roll && roll.primary.region!==primary)
      throw new Error('卷帘片段已变化，请重新打开。');
    const take=(r:Region,n:Note,period:number,occurrence?:number)=>{
      let cycle=occurrence ?? 0;
      if (r.loop) {
        const {first,last}=loopNoteCycles(n.tick,period,r.offset,r.length);
        if (occurrence===undefined && first<last)
          throw new Error('所选音符在循环片段中出现多次，请在多片段卷帘选定具体的一次或改按片段循环。');
        cycle=occurrence ?? first;
        if (cycle<first || cycle>last) throw new Error('所选音符不在片段的播放范围内。');
      } else if (cycle!==0) throw new Error('所选音符重复位置已失效。');
      const local=n.tick+cycle*period-r.offset;
      if (local<0 || local>=r.length) throw new Error('选区含被裁掉的音符，请仅选择片段内的音符。');
      const onset=r.start+local;
      // Keep a tail that sounds past the clip. A duration-zero MIDI trigger
      // must still belong to the half-open interval, even on a bar line.
      add(r.trackId,onset,onset+Math.max(1,n.duration));
    };
    if (roll) {
      const regions=new Set(p.regions), patterns=new Set(p.patterns);
      for (const id of ids) {
        const hit=roll.byId.get(id);
        if (!hit || !regions.has(hit.source.region) || !patterns.has(hit.source.pattern))
          throw new Error('所选音符来源已变化，请重新打开卷帘。');
        take(hit.source.region,hit.original,hit.source.pattern.length,hit.cycle);
      }
    } else {
      for (const n of pattern.notes) if (ids.has(n.id)) take(primary,n,pattern.length);
    }
    if (found!==ids.size) throw new Error('音符选区已变化，请重新选择。');
  }
  if (fit==='bars') {
    const meter=createMeterMap(p);
    start=meter.at(start).barStart;
    // The right locator is exclusive: a release exactly at a bar boundary
    // must not add a whole extra bar, including at a mid-bar meter change.
    end=meter.at(end-1).barEnd;
    if (end>MAX_PROJECT_TICK || end<=start) throw new Error('无法在工程范围内覆盖所选小节。');
  }
  const period=timing.seconds(end)-timing.seconds(start);
  if (!Number.isFinite(period) || period<MIN_PLAYBACK_LOOP_SECONDS-1e-9)
    throw new Error(fit==='exact' ? '选区不足 50 毫秒，请改用「按所在小节循环」或扩大选区。' : '所选小节不足 50 毫秒，请扩大选区。');
  return {start,end};
}
