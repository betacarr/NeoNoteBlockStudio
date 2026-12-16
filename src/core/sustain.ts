import { pitchChannel } from './pitch-edit-safety';
import { releaseTimeline, type ReleaseHit, type ReleaseTimeline } from './release-safety';
import type { ShapeSource } from './note-shape';
import type { Region, StoredMidiEvent } from './types';

interface Stamp { at:number; base:number; order:number }
interface Pedal extends Stamp { owner?:Region; stored:StoredMidiEvent; value:number }
export interface PedalSpan {
  channel:number; down:Pedal; up?:Pedal; repeated:boolean; others:number; selected:number;
}
interface Held {
  hit:ReleaseHit; release:number; span:PedalSpan; repeatAt?:number;
}
export interface SustainReport {
  source:ShapeSource; spans:PedalSpan[]; held:Held[]; others:number;
  line:ReleaseTimeline; otherControls:number[][]; uncertain:Set<number>; sharedEdges:Set<number>[];
  channels:number; count:number; collisions:number; incomplete:number;
}
const compare=(a:Stamp,b:Stamp)=>a.at-b.at || a.base-b.base || a.order-b.order;
const samePosition=(a:Stamp,b:Stamp)=>a.at===b.at && a.base===b.base && a.order===b.order;

function heldAt(spans:PedalSpan[],off:Stamp) {
  let lo=0,hi=spans.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (compare(spans[mid].down,off)<=0) lo=mid+1; else hi=mid;
  }
  const span=spans[lo-1];
  // Releasing at the exact same tick as pedal-up adds no duration.
  return span && (!span.up || off.at<span.up.at) ? span : undefined;
}

/** Inspect the emitted channel rather than assuming that the selected
 * pattern owns the pedal. Nothing is expanded back into the project. */
export function inspectSustain(source:ShapeSource):SustainReport {
  const p=source.project, routes=new Map(p.tracks.map((t,i)=>[t.id,pitchChannel(t,i)]));
  const selected=new Set<string>(), channels=new Set<number>();
  for (const {track,note} of source.selected) {
    if (track.drumPresetId) continue;
    selected.add(source.roll?.byId.get(note.id)?.original.id ?? note.id);
    channels.add(routes.get(track.id)!);
  }
  if (!channels.size) throw new Error('请先选择普通轨的发声音符；鼓组映射需单独处理。');
  const pulses:Pedal[][]=Array.from({length:16},()=>[]);
  const otherControls:number[][]=Array.from({length:16},()=>[]);
  const uncertain=new Set<number>(), sharedEdges=Array.from({length:16},()=>new Set<number>());
  let count=0;
  const line=releaseTimeline(p,channels,false,(channel,at,stored,owner)=>{
    const e=stored.event;
    if (e.type==='controller' && e.controllerType===64) {
      pulses[channel].push({at,base:at-stored.tick,order:stored.order,stored,owner,value:e.value});
      count++;
      return;
    }
    otherControls[channel].push(at);
    if (e.type==='controller' && ([66,69].includes(e.controllerType) || e.controllerType>=120))
      uncertain.add(channel);
  });
  const periods:PedalSpan[][]=Array.from({length:16},()=>[]);
  const boundaries=Array.from({length:16},()=>new Map<number,Pedal>());
  for (const ch of channels) {
    otherControls[ch].sort((a,b)=>a-b);
    let active:PedalSpan|undefined;
    for (const cc of pulses[ch].sort(compare)) {
      const prior=boundaries[ch].get(cc.at);
      if (prior) sharedEdges[ch].add(cc.at);
      if (prior && (prior.owner?.trackId!==cc.owner?.trackId || samePosition(prior,cc)))
        uncertain.add(ch);
      boundaries[ch].set(cc.at,cc);
      if (cc.value>=64) {
        if (active) active.repeated=true;
        else {
          active={channel:ch,down:cc,repeated:false,others:0,selected:0};
          periods[ch].push(active);
        }
      } else if (active) {
        active.up=cc;
        active=undefined;
      }
    }
  }

  const held:Held[]=[], touched=new Set<PedalSpan>();
  const next=new Map<number,{at:number; following?:number}>();
  let collisions=0,incomplete=0;
  // Reverse time gives the first following repeated key without rescanning
  // the rest of the score for every selected note.
  for (let i=line.hits.length-1;i>=0;i--) {
    const hit=line.hits[i],{channel,at,note:n}=hit;
    const key=channel*128+n.midi, prior=next.get(key);
    const following=prior?.at===at ? prior.following : prior?.at;
    if (prior?.at!==at) next.set(key,{at,following});
    if (!periods[channel].length) continue;
    const off={at:at+n.duration,base:at-n.tick,order:n.midiSource?.offOrder ?? (n.duration?-1e9:1e12+1)};
    const boundary=boundaries[channel].get(off.at);
    if (boundary && (boundary.owner?.trackId!==hit.track.id || samePosition(boundary,off) ||
        p.midi && hit.track.sourceMidiTrack!==undefined && n.midiSource?.offSourceTrack!==undefined &&
        n.midiSource.offSourceTrack!==hit.track.sourceMidiTrack)) uncertain.add(channel);
    const span=heldAt(periods[channel],off);
    if (!span) continue;
    if (!selected.has(n.id)) { span.others++; continue; }
    span.selected++;
    touched.add(span);
    if (!span.up) incomplete++;
    const repeatAt=following!==undefined && following>at &&
      (!span.up || following<span.up.at) ? following : undefined;
    if (repeatAt!==undefined) collisions++;
    held.push({hit,release:off.at,span,repeatAt});
  }
  held.reverse();
  const spans=[...touched].sort((a,b)=>compare(a.down,b.down) || a.channel-b.channel);
  return {source,spans,held,line,otherControls,uncertain,sharedEdges,channels:channels.size,count,
    others:spans.reduce((n,s)=>n+s.others,0),collisions,incomplete};
}
