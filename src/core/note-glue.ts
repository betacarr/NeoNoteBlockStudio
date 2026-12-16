import { notePropertiesEqual } from './editor-commands';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import type { ArticulationPlan,Piece } from './note-articulation';
import type { ShapeSource } from './note-shape';
import { pitchChannel } from './pitch-edit-safety';
import { releaseTimeline,verifyReleases } from './release-safety';
import type { Note,Region,Track } from './types';

interface Member { n:Note; at:number; track:Track; region:Region }

/** The inverse of a re-attack edit. Only exact, unambiguous seams qualify.
 * Do not fill silences or collapse unisons, contours, instrument overrides,
 * detune, spatial metadata or an independently performed release. */
export function planNoteGlue(s:ShapeSource):ArticulationPlan {
  if (s.ids.size>MAX_ROLL_OCCURRENCES) throw new Error('选区过大，请分批粘合。');
  const p=s.project, routes=new Map(p.tracks.map((t,i)=>[t.id,pitchChannel(t,i)]));
  const ends=new Map(p.patterns.map(pt=>[pt.id,pt.length]));
  const changes=new Map<string,Piece[]>(), lengths=new Map<string,number>(), channels=new Set<number>();
  const cutRows:ArticulationPlan['cutRows']=[], warnings:string[]=[];
  const groups=new Map<string,Member[]>();
  let removed=0, delay=false;
  function flush(members:Member[]) {
    if (members.length<2) return;
    const {n:first,track,region,at}=members[0], last=members[members.length-1].n;
    const end=last.tick+last.duration, duration=end-first.tick;
    if (track.drumPresetId) throw new Error('不能粘合映射鼓组触发键，避免移除整组子音。');
    if (at+duration>region.start+region.length || end>ends.get(region.patternId)!)
      throw new Error('有尾音越过片段或音符源末端，请先调整边界。');
    if (!!first.midiSource!==!!last.midiSource)
      throw new Error('首尾音的 MIDI 来源不同，无法保留原收音次序。');
    for (const {n} of members) {
      if (!notePropertiesEqual(first,{...n,id:first.id,tick:first.tick,duration:first.duration,midiSource:first.midiSource}))
        throw new Error('相邻同音的力度、声像、微调或乐器等属性不同，不会覆盖原有差异。');
      if (n!==last && n.midiSource?.releaseVelocity)
        throw new Error('待移除的收音带有独立释放力度，不能无损粘合。');
      if (lengths.has(n.id)) throw new Error('音符来源不唯一，请重新选择。');
      lengths.set(n.id,n.duration);
      if (n!==first) changes.set(n.id,[]);
    }
    const part:Piece={tick:first.tick,duration};
    if (first.midiSource && last.midiSource) part.midiSource={...last.midiSource,onOrder:first.midiSource.onOrder};
    changes.set(first.id,[part]);
    channels.add(routes.get(track.id)!);
    removed+=members.length-1;
    delay ||= !!track.delay?.enabled;
    if (cutRows.length<5) cutRows.push({track:track.name,midi:first.midi,at,end:at+duration,
      parts:members.length,attacks:members.slice(1,4).map(m=>m.at)});
  }
  // openShapeSource sorts by absolute time, not source-array order.
  for (const hit of s.selected) {
    const n=s.roll?.byId.get(hit.note.id)?.original ?? hit.note;
    if (!n.duration) continue;
    const key=JSON.stringify([hit.region.id,n.midi]);
    let lane=groups.get(key);
    if (!lane) { lane=[]; groups.set(key,lane); }
    const prior=lane[lane.length-1];
    if (prior && prior.at+prior.n.duration!==hit.tick) { flush(lane);lane.length=0; }
    lane.push({n,track:hit.track,region:hit.region,at:hit.tick});
  }
  for (const lane of groups.values()) flush(lane);
  if (removed) {
    // Validate every component against muted, folded and unselected notes on
    // the real MIDI route, not just the resulting outer note. This also
    // checks release ordering and controls at every removed internal seam.
    const line=releaseTimeline(p,channels,true);
    if (verifyReleases(p,line,lengths)) warnings.push('同通道含踏板，移除重复起音会改变叠响。');
    if (delay) warnings.push('已启用 Delay，粘合后重复起音的回声也会消失。');
  }
  return {source:s,command:{kind:'glue'},changes,cutRows,removed,added:0,
    skipped:s.ids.size-changes.size,warnings};
}
