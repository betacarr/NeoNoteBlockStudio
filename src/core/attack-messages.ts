import { messageCycles } from './expansion';
import { isMidiChannelEvent } from './midi-events';
import { MAX_ROLL_OCCURRENCES } from './multi-roll';
import type { Project,Region,StoredMidiEvent,Track } from './types';

interface RoutedMessage {
  stored:StoredMidiEvent; channel?:number; blocked:boolean;
  region?:Region; period:number; owner?:Track; index:number;
}
export const MIDI_MESSAGE_KINDS={
  pedal:'延音踏板',cc:'其他控制器',bend:'弯音',program:'音色切换',pressure:'触后',release:'独立起收音',route:'系统或端口',
} as const;
export type MessageKind=keyof typeof MIDI_MESSAGE_KINDS;
export interface AttackMessage {
  ownerId?:string; regionId?:string; owner:string; channel?:number; sourceTick:number;
  tick?:number; lastTick?:number; occurrences:number;
  kind:MessageKind; label:string; blocked:boolean;
}
const controllers:Record<number,string>={0:'音色库',1:'调制',7:'音量',10:'声像',11:'表情',32:'音色库',64:'延音踏板',66:'保持',67:'柔音',91:'混响',93:'合唱',120:'停止声音',121:'重置控制器',123:'全部收音'};
function name(e:StoredMidiEvent['event']):[MessageKind,string] {
  switch(e.type) {
    case 'controller':return [e.controllerType===64?'pedal':'cc','CC'+e.controllerType+(controllers[e.controllerType]?' '+controllers[e.controllerType]:'')+' · '+e.value];
    case 'pitchBend':return ['bend','弯音 · '+(e.value>0?'+':'')+e.value];
    case 'programChange':return ['program','Program Change · '+e.programNumber];
    case 'noteAftertouch':return ['pressure','按键触后 MIDI '+e.noteNumber+' · '+e.amount];
    case 'channelAftertouch':return ['pressure','通道触后 · '+e.amount];
    case 'noteOn':return ['release','独立起音 MIDI '+e.noteNumber+' · '+e.velocity];
    case 'noteOff':return ['release','独立收音 MIDI '+e.noteNumber+' · '+e.velocity];
    case 'portPrefix':return ['route','MIDI 端口 · '+e.port];
    default:return ['route','SysEx 系统消息'];
  }
}
export function messageTrackName(track:Track,index:number) {
  const text=track.name.trim().slice(0,42).replace(/\s+/g,' ');
  return '轨道 '+(index+1)+(text?'「'+text+(track.name.trim().length>42?'…':'')+'」':'');
}

/** Describe source messages, not presumed playback or discarded payloads.
 * The first/last occurrence calculation mirrors archived MIDI export, including
 * the terminal CC release and a split clip's right-owned boundary. */
export function describeAttackMessage({stored,channel,blocked,owner,index,region:r,period}:RoutedMessage):AttackMessage {
  const [kind,label]=name(stored.event);
  const sourceTick=stored.tick,offset=sourceTick-(r?.offset??0),base=(r?.start??0)+offset;
  const {first,last}=r?.loop ? messageCycles(sourceTick,period,r.offset,r.length,!!r.midiEndExclusive) :
    {first:0,last:r && (offset<0 || offset>r.length || r.midiEndExclusive && offset===r.length) ? -1 : 0};
  const occurrences=Math.max(0,last-first+1);
  return {kind,label,channel,blocked,ownerId:owner?.id,regionId:r?.id,
    owner:owner?messageTrackName(owner,index):'全局消息'+(stored.sourceTrack!==undefined?' · 源轨 '+(stored.sourceTrack+1):''),
    sourceTick,occurrences,tick:occurrences?base+first*period:undefined,lastTick:occurrences?base+last*period:undefined};
}
export function attackMessageDescription(row:AttackMessage) {
  const at=!row.occurrences ? '裁剪区外，源 tick '+row.sourceTick :
    row.occurrences>1 ? '首次 tick '+row.tick+'，共 '+row.occurrences+' 次' : 'tick '+row.tick;
  return [row.owner,row.channel!==undefined?'通道 '+(row.channel+1):'',row.label,at].filter(Boolean).join(' · ');
}

/** Same conservative rule for repeat, time transformations and diagnostics.
 * Test all stored messages on the effective channel, even if the source track
 * is muted, hidden, or that message is outside the current crop. */
export function scanAttackMessages(p:Project,rows:ReadonlySet<string>,first:number,capacity:string,
    visit:(entry:RoutedMessage)=>void) {
  const mapped=new Set<string>(),channels=new Map<string,number>(),routes=new Map<string,number|undefined>();
  const touched=new Set<number>(),indices=new Map<string,number>();
  for (const [index,t] of p.tracks.entries()) {
    indices.set(t.id,index);
    if (t.drumPresetId) { if (rows.has(t.id)) mapped.add(t.id); continue; }
    const channel=t.midiChannel ?? index%16;
    channels.set(t.id,channel);routes.set(t.id,p.midi ? t.sourceMidiTrack : undefined);
    if (rows.has(t.id)) touched.add(channel);
  }
  const patterns=new Map(p.patterns.map(pt=>[pt.id,pt]));
  let work=0;
  function check(messages:StoredMidiEvent[]|undefined,r?:Region,period=1) {
    const channel=r?channels.get(r.trackId):undefined, origin=r?r.start-r.offset:0;
    const index=r?indices.get(r.trackId)!:-1,owner=p.tracks[index];
    for (const stored of messages ?? []) {
      if (++work>2*MAX_ROLL_OCCURRENCES) throw new Error(capacity);
      const e=stored.event;
      if (e.type==='sysEx' || e.type==='endSysEx' || e.type==='portPrefix' && e.port!==0) {
        visit({stored,region:r,period,owner,index,blocked:true}); continue;
      }
      if (!isMidiChannelEvent(e) || !touched.has(channel ?? e.channel)) continue;
      // A program change before the phrase is static. A change at the same
      // tick is not presumed to precede the first attack.
      const blocked=!(e.type==='programChange' && !r?.loop && origin+stored.tick<first);
      visit({stored,region:r,period,owner,index,channel:channel ?? e.channel,blocked});
    }
  }
  check(p.midi?.conductor);
  for (const r of p.regions) {
    const pt=patterns.get(r.patternId)!;
    work+=pt.notes.length;
    if (work>2*MAX_ROLL_OCCURRENCES) throw new Error(capacity);
    if (channels.has(r.trackId)) check(pt.midiEvents,r,Math.max(1,pt.length));
  }
  return {mapped,channels,routes,touched,indices};
}
