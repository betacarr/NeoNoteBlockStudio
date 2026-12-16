import { useMemo, useState } from 'react';
import { noteScopeSource } from '../core/note-filter';
import type { MultiRoll } from '../core/multi-roll';
import type { Project } from '../core/types';
import { planVoiceExtraction, type VoiceMode, type VoicePlan, type VoiceSplit } from '../core/voice-extract';
import { Modal } from './Modal';
import './VoiceExtractEditor.css';

interface Props {
  project:Project; primaryId:string; ids:ReadonlySet<string>; editable:ReadonlySet<string>; roll?:MultiRoll;
  close:()=>void; apply:(plan:VoicePlan,label:string)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function VoiceExtractEditor(props:Props) {
  const [load]=useState(()=>{
    try {return {s:noteScopeSource(props.project,props.primaryId,props.ids,props.editable,props.roll),editable:props.editable};}
    catch (e) {return {error:message(e)};}
  });
  const [mode,setMode]=useState<VoiceMode>('move'), [split,setSplit]=useState<VoiceSplit>('voice');
  const [label,setLabel]=useState(''), [error,setError]=useState('');
  const s=load.s;
  const stale=!s || s.project!==props.project || s.primary.id!==props.primaryId ||
    s.input!==props.ids || s.roll!==props.roll || props.editable!==load.editable;
  const result=useMemo(()=>{
    if (!s || stale) return {error:load.error || '工程或选区已变化，请重新打开。'};
    try {return {plan:planVoiceExtraction(s,mode,split)};} catch(e) {return {error:message(e)};}
  },[s,stale,load,mode,split]);
  const plan=result.plan;
  const name=label.trim();
  const archived=plan?.parts.some(part=>part.route==='archive');
  const kit=plan?.parts.some(part=>part.route==='kit');
  const gmDrum=plan?.parts.some(part=>part.channel===9 && part.route!=='kit');
  return <Modal title="所选音符分轨" onClose={props.close}>
    <form className="modal-body voice-extract" onChange={()=>setError('')} onSubmit={event=>{
      event.preventDefault();
      if (!plan || stale || error) return;
      try {props.apply(plan,name);} catch(e){setError(message(e));}
    }}>
      <div className="voice-options">
        <label>操作<select aria-label="分轨操作" value={mode} onChange={e=>setMode(e.target.value as VoiceMode)}>
          <option value="move">分离到新轨</option><option value="copy">复制到新轨</option>
        </select></label>
        <label>分组<select aria-label="分轨依据" value={split} onChange={e=>setSplit(e.target.value as VoiceSplit)}>
          <option value="voice">每条来源轨一条</option><option value="key">按来源轨和键号</option>
        </select></label>
      </div>
      <p>{mode==='move' ? '从原轨移除所选音符，保留原片段和未选音符。' : '保留原轨所有音符，新轨与原轨将同时发声。'}
        {split==='key' && '鼓组按触发键拆分，不拆开同一键的映射叠音。'}</p>
      {plan && <section className="voice-summary" role="status">
        <div><b>{s!.selected.length} 个音符 → {plan.parts.length} 条新轨</b><span>{plan.clipCount} 个独立片段</span></div>
        <p>{s!.meter.format(plan.first)} 至 {s!.meter.format(plan.last)} · 保留起音、时值、声像与力度</p>
        <div className="voice-rows" tabIndex={0} aria-label="分轨结果预览">
          {plan.parts.map((part,i)=>{
            const title=name ? plan.parts.length===1 ? name : name+' · '+part.name : part.name;
            return <div key={i}>
              <span title={title}>{title}</span>
              <span>{part.count} 音</span>
              <span>{part.route==='kit' ? '映射鼓组' : 'Ch '+(part.channel+1)}</span>
            </div>;
          })}
        </div>
      </section>}
      {plan && <label>{plan.parts.length===1?'新轨名称':'名称前缀'}
        <input aria-label="分轨名称" type="text" maxLength={50} placeholder="留空使用预览名称" value={label} onChange={e=>setLabel(e.target.value)}/>
      </label>}
      {plan && <p>新轨加在列表末尾{plan.groups>0?'，分组内则紧跟来源轨':''}；不移动原有轨道。原片段的和弦标记和控制消息不复制。</p>}
      {archived && <p>源 MIDI 在导出时仍合并到原始轨道和通道。控制消息留在原片段，请勿删除原控制轨。</p>}
      {kit && <p>保留现有鼓组预设引用；修改共享预设仍会影响所有引用轨。</p>}
      {gmDrum && <p>打击乐仍走 MIDI 第 10 通道，不额外叠加触发。</p>}
      {(result.error || error) && <p role="alert">{result.error || error}</p>}
      <div className="button-row end">
        <button type="button" onClick={props.close}>取消</button>
        <button type="submit" className="primary" disabled={!plan || stale || !!error}>
          {mode==='move'?'分离到新轨':'复制到新轨'}
        </button>
      </div>
    </form>
  </Modal>;
}
