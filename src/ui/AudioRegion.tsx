import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AudioClip, Project } from '../core/types';
import type { WaveformPeaks } from '../core/reference';
import { createTempoMap } from '../core/time';
import type { MeterMap } from '../core/meter';
import { captureEditorPointer } from './pointer-capture';
import { audioWaveformPath } from './audio-waveform';

export function AudioRegion({project,clip,scale,peaks,meter,step,onMove,onMenu,onSelect,selected=false,viewportLeft=0,viewportWidth=1600}:{project:Project;clip:AudioClip;scale:number;peaks?:WaveformPeaks;meter:MeterMap;step:number;selected?:boolean;viewportLeft?:number;viewportWidth?:number;onSelect?:(additive?:boolean)=>void;onMove:(id:string,start:number,trackId:string)=>void;onMenu:(clip:AudioClip,x:number,y:number)=>void}){
 const track=project.tracks.find(t=>t.id===clip.trackId)!;
 const [preview,setPreview]=useState<number>();
 const drag=useRef<{pointer:number;x:number;y:number;scroll:number;start:number;owner:Project;stop:()=>void}|undefined>(undefined);
 const cancel=()=>{const active=drag.current;drag.current=undefined;setPreview(undefined);active?.stop();};
 useLayoutEffect(()=>{if(drag.current&&drag.current.owner!==project)cancel();},[project]);
 useEffect(()=>()=>{const active=drag.current;drag.current=undefined;active?.stop();},[]);
 const shown=preview??clip.start,timing=useMemo(()=>createTempoMap(project),[project.tempos,project.ppq]);
 const width=Math.max(14,(timing.tick(timing.seconds(shown)+clip.durationSeconds)-shown)*scale);
 const waveLeft=Math.max(0,Math.floor(viewportLeft-shown*scale)),waveWidth=Math.max(0,Math.min(width-waveLeft,Math.ceil(viewportLeft+viewportWidth-shown*scale)-waveLeft));
 const waveform=useMemo(()=>peaks&&waveWidth>0?audioWaveformPath(peaks,timing,shown,clip.offsetSeconds,clip.durationSeconds,scale,waveLeft,waveWidth):'',[peaks,timing,shown,clip.offsetSeconds,clip.durationSeconds,scale,waveLeft,waveWidth]);
 return <div role="button" tabIndex={0} aria-label={`音频片段 ${clip.name}`} aria-pressed={selected} data-audio-clip-id={clip.id} data-start-tick={clip.start} data-muted={!!clip.muted} className={`audio-region${clip.muted?' clip-muted':''}${selected?' selected':''}`} style={{left:shown*scale,width,'--track-color':track.color,outline:selected?'2px solid var(--accent)':undefined,outlineOffset:selected?-2:undefined} as CSSProperties} title={`${clip.name} · ${clip.durationSeconds.toFixed(2)} 秒${clip.muted?' · 片段已静音':''}；单击选择，Shift 点击多选；右键：处理 → 分轨分析`}
  onContextMenu={e=>{e.preventDefault();e.stopPropagation();if(!selected)onSelect?.();onMenu(clip,e.clientX,e.clientY);}}
  onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();onSelect?.(e.shiftKey);}if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();if(!selected)onSelect?.();const b=e.currentTarget.getBoundingClientRect();onMenu(clip,b.left,b.bottom);}}}
  onDoubleClick={e=>e.stopPropagation()}
  onPointerDown={e=>{if(e.button!==0||drag.current)return;e.preventDefault();e.stopPropagation();onSelect?.(e.shiftKey);if(track.locked||e.shiftKey)return;const scroll=e.currentTarget.closest('.arrangement-scroll');const active={pointer:e.pointerId,x:e.clientX,y:e.clientY,scroll:scroll?.scrollLeft??0,start:clip.start,owner:project,stop:()=>{}};drag.current=active;const stop=captureEditorPointer(e.currentTarget,e.pointerId,cancel);if(drag.current===active)active.stop=stop;else stop();}}
  onPointerMove={e=>{
    const d=drag.current;if(!d||e.pointerId!==d.pointer)return;
    const dx=e.clientX-d.x+(e.currentTarget.closest('.arrangement-scroll')?.scrollLeft??0)-d.scroll;
    setPreview(Math.abs(dx)<2?d.start:Math.max(0,meter.snap(d.start+dx/scale,step)));
  }}
  onPointerUp={e=>{
    const d=drag.current;if(!d||e.pointerId!==d.pointer)return;
    const dx=e.clientX-d.x+(e.currentTarget.closest('.arrangement-scroll')?.scrollLeft??0)-d.scroll;
    const stationaryX=Math.abs(dx)<2;
    cancel();
    if(project!==d.owner||stationaryX&&Math.abs(e.clientY-d.y)<2)return;
    const lane=e.currentTarget.ownerDocument.elementFromPoint(e.clientX,e.clientY)?.closest('.arrangement-lane');
    const target=project.tracks.find(t=>t.id===lane?.getAttribute('data-track-id'));
    const start=stationaryX?d.start:Math.max(0,meter.snap(d.start+dx/scale,step));
    if(Number.isFinite(start)&&target?.kind==='audio'&&!target.audioGroup&&!target.locked&&(start!==clip.start||target.id!==clip.trackId))onMove(clip.id,start,target.id);
  }}
  onPointerCancel={e=>{if(drag.current?.pointer===e.pointerId)cancel();}} onLostPointerCapture={e=>{if(drag.current?.pointer===e.pointerId)cancel();}}>
  <strong>{clip.muted?'静音 · ':''}{clip.name}{!peaks&&' · 正在读取波形…'}</strong><svg style={{left:waveLeft,width:waveWidth}} viewBox={`0 0 ${Math.max(1,waveWidth)} 32`} preserveAspectRatio="none" aria-label="音频波形" data-waveform-ready={!!peaks}><line x1="0" y1="16" x2={waveWidth} y2="16" stroke="currentColor" opacity=".25"/><path d={waveform} vectorEffect="non-scaling-stroke" style={{strokeWidth:1}}/></svg>
 </div>;
}
