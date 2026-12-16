import { current, isDraft } from 'immer';
import { expansionError } from './expansion';
import { noteName, TRACK_COLORS } from './instruments';
import { assertNoteEditBudget } from './note-edit';
import { filterOwners, filterOwnersEditable, type NoteScopeSource } from './note-filter';
import { arrangementTrackVisibility } from './arrangement-track-visibility';
import { renderNoteEvents, uid, validateProject } from './project';
import type { Note, Pattern, Project, Region, Track } from './types';

export type VoiceMode = 'move' | 'copy';
export type VoiceSplit = 'voice' | 'key';
export interface VoicePart {
  track:Track; key?:number; name:string; channel:number; route:'archive'|'same'|'free'|'kit';
  count:number; clips:Map<string,Note[]>;
}
export interface VoicePlan {
  source:NoteScopeSource; mode:VoiceMode; split:VoiceSplit; parts:VoicePart[];
  clipCount:number; originCount:number; groups:number; first:number; last:number;
}
export interface ExtractedVoice { tracks:Track[]; regions:Region[]; patterns:Pattern[]; primaryId:string }

function slotName(p:Project,t:Track,key?:number) {
  if (key===undefined) return t.name+' · 声部';
  const mapping=t.drumPresetId && p.drumPresets?.find(d=>d.id===t.drumPresetId)?.mappings.find(m=>m.trigger===key);
  const label=mapping && mapping.name || noteName(key);
  return t.name+' · '+label+' ('+key+')';
}

/** Keep existing rows and all implicit channel assignments intact. Imported
 * MIDI voices stay in their source bucket. Never split their controllers,
 * nor add a program change on an unrelated occupied channel. */
function assignRoutes(project:Project, slots:VoicePart[], mode:VoiceMode) {
  const channels=new Map<string,number>(), occupied=new Set<number>();
  const programs=new Map(project.instruments.map(i=>[i.id,i.gmProgram ?? 0]));
  const programByChannel=new Map<number,number>(), unsafe=new Set<number>(), controlled=new Set<number>();
  const eventSources=new Set(project.patterns.filter(p=>p.midiEvents?.length).map(p=>p.id));
  const expression=new Set(project.regions.filter(r=>eventSources.has(r.patternId)).map(r=>r.trackId));
  project.tracks.forEach((t,i)=>{
    const c=t.midiChannel ?? i%16, program=programs.get(t.instrumentId) ?? 0;
    channels.set(t.id,c); occupied.add(c);
    if (expression.has(t.id) || t.sourceMidiTrack!==undefined) controlled.add(c);
    if (expression.has(t.id) || t.sourceMidiTrack!==undefined ||
        programByChannel.has(c) && programByChannel.get(c)!==program) unsafe.add(c);
    programByChannel.set(c,program);
  });
  for (const part of slots) {
    const t=part.track, c=channels.get(t.id)!;
    if (t.drumPresetId) {
      if (t.sourceMidiTrack!==undefined || expression.has(t.id))
        throw new Error('映射鼓组还带有原始 MIDI 消息，不能安全独立分轨。');
      part.channel=c; part.route='kit'; continue;
    }
    if (mode==='copy' && c===9)
      throw new Error('MIDI 第 10 通道是打击乐通道，复制会叠加相同触发键。请改用「分离」。');
    if (t.sourceMidiTrack!==undefined) {
      if (!project.midi || t.midiChannel===undefined)
        throw new Error('旧版 MIDI 没有完整的原始事件路由，请先重新导入。');
      if (mode==='copy') throw new Error('原始 MIDI 音轨请用「分离」保留控制消息；复制会造成同通道同音冲突。');
      part.channel=c; part.route='archive'; continue;
    }
    if (controlled.has(c)) throw new Error('此输出通道有无法归属的 MIDI 控制消息，不能安全拆分。');
    // A move changes no note count. Re-using the original output is safe only
    // when repeating its initial GM program cannot change another track.
    if (mode==='move' && !unsafe.has(c) && !project.midi) {
      part.channel=c; part.route='same'; continue;
    }
    if (c===9) throw new Error('MIDI 10 通道可能用于打击乐，无法安全改到其它通道。');
    const free=Array.from({length:16},(_,i)=>i).find(ch=>ch!==9 && !occupied.has(ch));
    if (free===undefined) throw new Error('没有足够的独立 MIDI 通道。请尝试「分离」、减少来源轨或改用按来源轨分组。');
    occupied.add(free); part.channel=free; part.route='free';
  }
}

/** Group by original track first. Timbral, drum and routing domains never mix.
 * Within each part retain one new independent region per originating clip. */
export function planVoiceExtraction(source:NoteScopeSource, mode:VoiceMode, split:VoiceSplit):VoicePlan {
  if (!['move','copy'].includes(mode) || !['voice','key'].includes(split)) throw new Error('分轨方式无效。');
  if (!source.input.size) throw new Error('请在钢琴卷帘里先选择音符。');
  if (source.selected.length!==source.input.size)
    throw new Error('选区含锁定、隐藏、共享、循环、静音或片段范围外的音符，未执行分轨。');
  const p=source.project, rows=new Map<string,Map<number,VoicePart>>();
  let clipCount=0, first=Infinity, last=-Infinity, count=0;
  for (const hit of source.selected) {
    const t=hit.track, r=hit.region;
    if (t.parentTrackId || t.audioGroup || t.kind==='audio' || t.locked)
      throw new Error('不能对音频子轨或锁定轨进行音符分轨。');
    const note=source.roll ? source.roll.byId.get(hit.note.id)?.original : hit.note;
    if (!note) throw new Error('音符来源已失效，请重新选择。');
    const key=split==='key' ? note.midi : -1;
    if (!rows.has(t.id)) rows.set(t.id,new Map());
    const row=rows.get(t.id)!;
    let part=row.get(key);
    if (!part) {
      if (++count>128) throw new Error('一次最多生成 128 条轨道，请缩小选区后再分轨。');
      const pitch=split==='key' ? key : undefined;
      part={track:t,key:pitch,name:slotName(p,t,pitch),count:0,clips:new Map(),channel:0,route:'same'};
      row.set(key,part);
    }
    if (!part.clips.has(r.id)) { part.clips.set(r.id,[]); clipCount++; }
    part.clips.get(r.id)!.push(note); part.count++;
    first=Math.min(first,hit.tick); last=Math.max(last,hit.tick);
  }
  if (p.tracks.length+count>10000 || p.regions.length+clipCount>100000 || p.patterns.length+clipCount>100000)
    throw new Error('分轨后轨道、片段或源数量将超过工程安全上限。');
  const parts:VoicePart[]=[];
  for (const t of p.tracks) {
    const row=rows.get(t.id);
    if (row) parts.push(...[...row.values()].sort((a,b)=>(b.key ?? 0)-(a.key ?? 0)));
  }
  if (parts.length!==count) throw new Error('来源轨道已变化。');
  assignRoutes(p,parts,mode);
  const groups=(p.arrangementTrackGroups ?? []).filter(g=>g.trackIds.some(id=>rows.has(id)));
  if (groups.some(g=>g.collapsed)) throw new Error('请先展开所有来源轨道。');
  const grouped=groups.flatMap(g=>g.trackIds.filter(id=>rows.has(id)));
  if (new Set(grouped).size!==grouped.length) throw new Error('来源轨道有重复分组，请先整理轨道。');
  return {source,mode,split,parts,clipCount,originCount:rows.size,groups:groups.length,first,last};
}

/** Mirror the existing mapped-drum exporter limit rather than creating a
 * project whose next MIDI export will lose voices or fail unexpectedly. */
function checkKitRoutes(p:Project) {
  if (!p.tracks.some(t=>t.drumPresetId)) return;
  const occupied=new Set([9]), mapped=new Set<string>();
  p.tracks.forEach((t,i)=>{
    if (t.drumPresetId) mapped.add(t.id);
    else occupied.add(t.midiChannel ?? i%16);
  });
  const needed=new Set<string>();
  for (const note of renderNoteEvents(p,true).notes) if (mapped.has(note.trackId)) {
    needed.add(JSON.stringify([note.trackId,note.effectiveInstrument]));
    if (needed.size+occupied.size>16) throw new Error('分轨后鼓组映射将超过可用的独立 MIDI 通道，未修改工程。');
  }
}

/** Commit to a single draft only after validating the exact prospective
 * document. Original controls never appear on a second track. Existing IDs
 * survive a move. Copies are deep, independent and receive fresh IDs. */
export function commitVoiceExtraction(project:Project, plan:VoicePlan, label=''):ExtractedVoice {
  const s=plan.source, p=isDraft(project) ? current(project) : project;
  if (p!==s.project || !filterOwnersEditable(p,arrangementTrackVisibility(p).editable,filterOwners(s,s.input)))
    throw new Error('工程或来源轨道已变化，请重新选择。');
  const name=label.trim();
  if (name.length>50 || /[\u0000-\u001f]/.test(name)) throw new Error('轨道名称不能超过 50 个字或包含控制符。');
  // Never trust a stale preview's note arrays or target channel numbers.
  const {parts,mode,groups}=planVoiceExtraction(s,plan.mode,plan.split);
  const clips=new Map(p.regions.map(r=>[r.id,r])), patterns=new Map(p.patterns.map(t=>[t.id,t]));
  const order=new Map(p.regions.map((r,i)=>[r.id,i]));
  const moved=new Map<string,Set<string>>(), siblings=new Map<string,string[]>();
  const result:ExtractedVoice={tracks:[],patterns:[],regions:[],primaryId:''};
  for (const part of parts) {
    const t=part.track;
    const display=!name ? part.name : parts.length===1 ? name : name+' · '+part.name;
    const row:Track={...structuredClone(t),id:uid(),name:display,midiChannel:part.channel,
      color:TRACK_COLORS[(p.tracks.length+result.tracks.length)%TRACK_COLORS.length]};
    result.tracks.push(row);
    const ids=siblings.get(t.id) ?? [];
    ids.push(row.id); siblings.set(t.id,ids);
    // Multi-roll paints its primary last. Keep the document's original
    // relative order instead, even if the user changed the writing clip.
    for (const [id,notes] of [...part.clips].sort(([a],[b])=>order.get(a)!-order.get(b)!)) {
      const r=clips.get(id), pattern=r && patterns.get(r.patternId);
      if (!r || !pattern || r.trackId!==t.id || r.loop) throw new Error('来源片段已失效。');
      const taken=moved.get(pattern.id) ?? new Set<string>();
      const extracted:Pattern={id:uid(),name:display+' · '+(r.name || pattern.name),length:pattern.length,notes:[]};
      for (const n of notes) {
        if (taken.has(n.id)) throw new Error('来源音符重复，未执行分轨。');
        taken.add(n.id);
        if (mode==='move') extracted.notes.push(n);
        else {
          const copy=structuredClone(n);
          copy.id=uid();
          // A copied note must not release through a different, historical track.
          if (copy.midiSource) delete copy.midiSource.offSourceTrack;
          extracted.notes.push(copy);
        }
      }
      moved.set(pattern.id,taken);
      // Preserve a short imported track's exact EOT. Without this inert
      // sentinel the SMF writer would round its end to the last bar. Control,
      // expression and metadata events stay solely on the original track.
      if (part.route==='archive') {
        const ends=pattern.midiEvents?.filter(e=>e.event.type==='endOfTrack');
        if (ends && ends.length>1) throw new Error('原始 MIDI 片段含重复的结束标记，未修改工程。');
        if (ends?.length) extracted.midiEvents=[{...structuredClone(ends[0]),id:uid()}];
      }
      result.patterns.push(extracted);
      // Chord analysis and expression belong to the source clip. A partial
      // voice does not inherit its chord annotations or MIDI control stream.
      const region:Region={id:uid(),patternId:extracted.id,trackId:row.id,
        start:r.start,length:r.length,offset:r.offset,loop:false,
        ...(r.muted ? {muted:true} : {}),
        ...(r.midiEndExclusive ? {midiEndExclusive:true} : {})};
      result.regions.push(region);
      if (id===s.primary.id && !result.primaryId) result.primaryId=region.id;
    }
  }
  result.primaryId ||= result.regions[0].id;
  const projected:Project={
    ...p, tracks:[...p.tracks,...result.tracks],
    regions:[...p.regions,...result.regions],
    patterns:[...p.patterns.map(pattern=>{
      const taken=moved.get(pattern.id);
      if (mode!=='move' || !taken) return pattern;
      const notes=pattern.notes.filter(n=>!taken.has(n.id));
      if (notes.length+taken.size!==pattern.notes.length) throw new Error('来源音符已变化，请重新选择。');
      return {...pattern,notes};
    }),...result.patterns],
  };
  if (groups) projected.arrangementTrackGroups=p.arrangementTrackGroups?.map(g=>
    g.trackIds.some(id=>siblings.has(id)) ? {...g,trackIds:g.trackIds.flatMap(id=>[id,...siblings.get(id) ?? []])} : g);
  validateProject(projected);
  const expansion=expansionError(projected,true);
  if (expansion) throw new Error(expansion);
  assertNoteEditBudget(projected);
  checkKitRoutes(projected);
  project.tracks=projected.tracks;
  project.regions=projected.regions;
  project.patterns=projected.patterns;
  if (groups) project.arrangementTrackGroups=projected.arrangementTrackGroups;
  return result;
}
