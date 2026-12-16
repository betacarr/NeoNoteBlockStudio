import { createProject, renderNoteEvents, uid } from '../core/project';
import { createTempoMap } from '../core/time';
import { loopNoteCycles, MAX_PROJECT_TICK } from '../core/expansion';
import { delayTapUpperBound } from '../core/delay';
import type { LocatorSelection } from '../core/selection-locators';
import type { Note, Project, Region, Track } from '../core/types';
import { monitorBackend, monitorNoteEvents } from './backends/instrument';

export interface PhraseSource {
  project:Project; visible:ReadonlySet<string>; selection:LocatorSelection;
}
const MAX_HITS=2048,MAX_VOICES=4096,MAX_SECONDS=60;
const tooMany='选段过大：最多试听 2048 次原始起音，鼓组和 Delay 展开后最多 4096 次。请缩小选区。';
const tooLong='选段或衍生音超过 60 秒，请缩小选区。长段请使用标尺循环播放。';
const stale='选区来源已变化或轨道不可见，请重新选择。';
interface Hit { note:Note; tick:number; track:Track; silent:boolean }

/** Read only concrete selected occurrences. Do not expand the whole score or
 * unmute the original: a linked phrase may have aliases on unselected rows. */
function occurrences({project:p,visible,selection:s}:PhraseSource,levels?:ReadonlyMap<string,number>) {
  if (levels && (s.kind!=='notes' || levels.size>s.ids.size)) throw new Error('所选力度必须对应卷帘中的具体音符。');
  let replaced=0;
  const tracks=new Map(p.tracks.map(t=>[t.id,t])), regions=new Map(p.regions.map(r=>[r.id,r]));
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt])),hits:Hit[]=[];
  let first=Infinity,last=0,muted=0,zero=0,work=0;
  function owner(r:Region) {
    const t=tracks.get(r.trackId),pt=patterns.get(r.patternId);
    if (!pt || !t || t.kind==='audio' || !visible.has(t.id)) throw new Error(stale);
    return {t,pt};
  }
  function take(r:Region, t:Track,n:Note,local:number,id=n.id) {
    // Preview a virtual occurrence, not every note with a shared source id.
    if (levels?.has(id)) {
      const value=levels.get(id)!;
      if (!(n.velocity>0 && Number.isFinite(value) && value>0 && value<=1)) throw new Error('试听力度无效。');
      n={...n,velocity:value};replaced++;
    }
    if (hits.length>=MAX_HITS) throw new Error(tooMany);
    const tick=r.start+local,end=tick+Math.max(1,n.duration);
    if (local<0 || local>=r.length || !Number.isSafeInteger(tick) || !Number.isSafeInteger(end) ||
        tick<0 || end>MAX_PROJECT_TICK) throw new Error('所选音符不在当前片段或有效时间范围内。');
    const silent=!!(t.muted || r.muted || n.muted);
    first=Math.min(first,tick);last=Math.max(last,end);
    if (silent) muted++;
    if (!n.velocity) zero++;
    hits.push({note:n,tick,track:t,silent});
  }
  if (s.kind==='clips') {
    if (s.audio.size) throw new Error('仅支持 MIDI 片段。请先取消选中音频片段。');
    if (s.regions.size>MAX_HITS) throw new Error(tooMany);
    for (const id of s.regions) {
      const r=regions.get(id);
      if (!r) throw new Error(stale);
      const {t,pt}=owner(r);
      work+=pt.notes.length;
      if (work>500000) throw new Error(tooMany);
      for (const n of pt.notes) {
        const local=n.tick-r.offset;
        if (!r.loop) { if (local>=0 && local<r.length) take(r,t,n,local);continue; }
        const cycles=loopNoteCycles(n.tick,pt.length,r.offset,r.length);
        if (cycles.last-cycles.first+1>MAX_HITS-hits.length) throw new Error(tooMany);
        for (let k=cycles.first;k<=cycles.last;k++) take(r,t,n,local+k*pt.length);
      }
    }
  } else {
    const primary=regions.get(s.primaryId);
    if (!primary || s.ids.size>MAX_HITS) throw new Error(primary?tooMany:stale);
    const {t,pt}=owner(primary),roll=s.roll;
    if (roll) {
      if (roll.problem || roll.primary.region!==primary) throw new Error(roll.problem || stale);
      for (const id of s.ids) {
        const hit=roll.byId.get(id);
        if (!hit) throw new Error(stale);
        const {region:r,pattern,track}=hit.source;
        if (regions.get(r.id)!==r || patterns.get(r.patternId)!==pattern || tracks.get(r.trackId)!==track ||
            !visible.has(r.trackId) || track.kind==='audio') throw new Error(stale);
        take(r,track,hit.original,hit.original.tick+hit.cycle*pattern.length-r.offset,id);
      }
    } else {
      if (primary.loop) throw new Error('循环源中的音符对应多次起音。请在编曲区选择循环片段，或在多片段卷帘指定其中一遍。');
      for (const n of pt.notes) if (s.ids.has(n.id)) take(primary,t,n,n.tick-primary.offset);
    }
    if (hits.length!==s.ids.size || levels && replaced!==levels.size) throw new Error(stale);
  }
  if (!hits.length) throw new Error('选区没有可试听的起音。请选择 MIDI 片段或音符。');
  return {hits,first,last,muted,zero};
}

/** Preflight before materializing a potentially very large kit/Delay expansion.
 * A GM monitor plays the trigger directly; a Minecraft kit renders its hits. */
function budget(preview:Project,native:boolean) {
  const timing=createTempoMap(preview),kits=new Map(preview.drumPresets?.map(k=>[k.id,k]));
  let total=0;
  function voice(t:Track,start:number,length:number) {
    const d=t.delay,duration=d?.timeUnit==='seconds' ?
      timing.seconds(start+length)-timing.seconds(start) : length/preview.ppq;
    total+=1+(d ? delayTapUpperBound(d,duration) : 0);
    if (total>MAX_VOICES) throw new Error(tooMany);
  }
  for (const [i,t] of preview.tracks.entries()) {
    const preset=t.drumPresetId && (native || monitorBackend(preview,t)!=='soundfont') ? kits.get(t.drumPresetId) : undefined;
    for (const n of preview.patterns[i].notes) {
      if (!preset) {voice(t,n.tick,n.duration);continue;}
      const m=preset.mappings.find(m=>m.trigger===n.midi);
      if (!m) throw new Error('当前鼓组没有设置触发键 MIDI '+n.midi+' 的映射。');
      for (const hit of m.notes) voice(t,n.tick+preview.ppq*hit.offsetBeats,preview.ppq*hit.durationBeats);
    }
  }
  const events=(native?renderNoteEvents(preview):monitorNoteEvents(preview)).notes;
  if (events.length>MAX_VOICES) throw new Error(tooMany);
  if (events.some(n=>timing.seconds(n.absoluteTick+Math.max(1,n.duration))>MAX_SECONDS)) throw new Error(tooLong);
  return events.filter(n=>n.gain>0).length;
}

/** One-shot, independent of the transport. The origin remains the first
 * selected attack on both sides of a comparison, even if currently muted.
 * Keep tempo changes after the last selected attack for delayed responses. */
export function planPhraseAudition(source:PhraseSource,includeMuted=false,native=false,levels?:ReadonlyMap<string,number>) {
  const {project:p}=source;
  const {hits,first,last,muted,zero}=occurrences(source,levels);
  const preview=createProject(),timing=createTempoMap(p);
  const active=timing.events.filter(e=>e.tick<=first).at(-1)!;
  preview.audio={...p.audio};preview.ppq=p.ppq;
  preview.tempos=[{tick:0,bpm:active.bpm},...timing.events.filter(e=>e.tick>first).map(e=>({tick:e.tick-first,bpm:e.bpm}))];
  const duration=createTempoMap(preview).seconds(last-first);
  if (!Number.isFinite(duration) || duration>MAX_SECONDS) throw new Error(tooLong);
  preview.instruments=p.instruments;preview.assets=p.assets;preview.drumPresets=p.drumPresets;
  preview.regions=[];preview.patterns=[];preview.tracks=[];
  const grouped=new Map<string,Note[]>();
  for (const {note,tick,track,silent} of hits) {
    if (!note.velocity || silent && !includeMuted) continue;
    const notes=grouped.get(track.id) ?? [];
    const n={...note,id:uid(),tick:tick-first};
    delete n.muted;
    notes.push(n);grouped.set(track.id,notes);
  }
  for (const t of p.tracks) {
    const notes=grouped.get(t.id);
    if (!notes) continue;
    const length=last-first,patternId=uid();
    preview.tracks.push({...t,muted:false,solo:false});
    preview.patterns.push({id:patternId,name:t.name,length,notes});
    preview.regions.push({id:uid(),patternId,trackId:t.id,start:0,length,offset:0,loop:false});
  }
  const voices=grouped.size ? budget(preview,native) : 0;
  return {source,preview,first,last,duration,muted,zero,voices,count:hits.length,tracks:new Set(hits.map(h=>h.track.id)).size};
}
