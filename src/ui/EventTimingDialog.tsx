import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { noteName } from '../core/instruments';
import { createTempoMap } from '../core/time';
import { checkedSelection, type NoteScopeSource } from '../core/note-filter';
import { openShapeSource } from '../core/note-shape';
import { planTimeShape, type TimeShapePlan } from '../core/note-time-shape';
import { MidiTimingBlocked } from '../core/attack-safety';
import { EventMessages } from './EventMessages';
import './EventTimingDialog.css';

interface Props {
  source:NoteScopeSource; ids:ReadonlySet<string>; editable:ReadonlySet<string>; back:()=>void;
  retime:(source:NoteScopeSource,plan:TimeShapePlan,accepted:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
const signed=(n:number)=>(n>0?'+':'')+n;
interface Values { absolute:boolean; start:string; gate:'offset'|'set'; length:string }

export function EventTimingDialog({source,ids,editable,back,retime}:Props) {
  const input=useRef<HTMLInputElement>(null);
  const [inspecting,setInspecting]=useState<number>();
  useLayoutEffect(()=>{input.current?.focus();input.current?.select();},[inspecting]);
  const [load]=useState(()=>{
    try {
      const s=openShapeSource(source.project,source.primary.id,checkedSelection(source,ids),editable,source.roll);
      if (s.silent || !s.selected.length) throw new Error('所选事件含零力度音符。请返回表内取消这些行的选择，其他行未改动。');
      return {s};
    } catch (error) {return {error:message(error)};}
  });
  const tempo=useMemo(()=>createTempoMap(source.project),[source.project]);
  const [values,setValues]=useState<Values>({absolute:false,start:'0',gate:'offset',length:'0'});
  const [accepted,setAccepted]=useState<TimeShapePlan>(),[error,setError]=useState('');
  const update=(v:Partial<Values>)=>{setValues({...values,...v});setAccepted(undefined);setError('');};
  const query=useDeferredValue(values), ready=query===values;
  const s=load.s, old=s?.selected[0];
  const result=useMemo(()=>{
    if (!s || !old) return {error:load.error};
    try {
      if (!/^[-+]?\d+$/.test(query.start) || !/^[-+]?\d+$/.test(query.length))
        throw new Error('起音和时值均须填写整数 tick。');
      const offset=Number(query.start)-(query.absolute ? old.tick : 0);
      return {plan:planTimeShape(s,{kind:'events',offset,gate:query.gate,ticks:Number(query.length)})};
    } catch (error) {
      return {error:message(error),blockedAt:error instanceof MidiTimingBlocked ? error.first : undefined};
    }
  },[s,old,query,load.error]);
  const plan=ready ? result.plan : undefined;
  const canCommit=!!plan?.changes.size && (!plan.warnings.length || plan===accepted);
  if (inspecting!==undefined)
    return <EventMessages source={source} ids={ids} limit={inspecting} back={()=>setInspecting(undefined)}/>;
  return <div className="modal-body note-events event-time">
    <h3>时间微调 · {ids.size} 个音符</h3>
    {old && <>
      <p>工程每拍 {source.project.ppq} tick。移动整批起音，保留它们的相对间隔；片段、变速和拍号位置不变。</p>
      <div className="event-time-fields">
        <div><select aria-label="起音方式" value={values.absolute?'absolute':'offset'} onChange={e=>{
          const absolute=e.target.value==='absolute', n=Number(values.start);
          const start=values.start.trim() && Number.isSafeInteger(n) ? n+(absolute?old.tick:-old.tick) : absolute?old.tick:0;
          update({absolute,start:String(start)});
        }}>
          <option value="offset">起音增减</option><option value="absolute">首音移至</option>
        </select>
        <input ref={input} aria-label="起音 tick" type="text" maxLength={14} value={values.start}
          onChange={e=>update({start:e.target.value})}/><span>tick</span></div>
        <div><select aria-label="时值方式" value={values.gate} onChange={e=>{
          const gate=e.target.value==='set'?'set':'offset';
          update({gate,length:gate==='set'?String(old.note.duration):'0'});
        }}>
          <option value="offset">时值增减</option><option value="set">统一时值</option>
        </select>
        <input aria-label="时值 tick" type="text" maxLength={14} value={values.length} onChange={e=>update({length:e.target.value})}/><span>tick</span></div>
      </div>
      <p>{values.absolute ? '用从 0 开始的工程 tick 指定原选区中最早一音。' : '起音填正数向后移，负数向前移。'}
        {values.gate==='set'?'所有所选音符都改为这个时值。':'时值填 0 保持不变，填负数缩短。'}</p>
    </>}
    {!ready && <p role="status">正在检查同通道事件…</p>}
    {plan && <>
      <div className="event-time-preview">
        <b>首音 {source.meter.format(plan.first)} → {source.meter.format(plan.newFirst)} · {signed(plan.newFirst-plan.first)} tick</b>
        <span>起音 {tempo.seconds(plan.first).toFixed(3)} → {tempo.seconds(plan.newFirst).toFixed(3)} 秒 · 跨度 {plan.oldSeconds.toFixed(3)} → {plan.seconds.toFixed(3)} 秒</span>
        {!!plan.timeRows.length && <div className="event-time-rows" aria-label="时间微调预览">
          <div><span>轨道</span><span>音高</span><span>工程起音 · tick</span><span>时值 · tick</span></div>
          {plan.timeRows.map((r,i)=><div key={i}><span title={r.name}>{r.name}</span><span>{noteName(r.midi)}</span>
            <span>{r.before} → {r.after}</span><span>{r.oldLength} → {r.newLength}</span></div>)}
        </div>}
        {!!(plan.off8 || plan.off12) && <span>移动后未落在 NBS 网格的起音：每拍 8 格 {plan.off8} 个 · 每拍 12 格 {plan.off12} 个。不会自动吸附。</span>}
        {!!plan.muted && <span>含 {plan.muted} 个静音来源，保留其静音设置。</span>}
      </div>
      {!!plan.warnings.length && <label className="event-time-warning"><input type="checkbox" aria-label="已核对事件时间"
        checked={accepted===plan} onChange={e=>setAccepted(e.target.checked?plan:undefined)}/>
        <span>{plan.warnings.join('')} 已核对事件时间。</span></label>}
    </>}
    {ready && (error || result.error) && <p role="alert">{error || result.error}</p>}
    <div className="event-actions"><span aria-live="polite">{plan ? plan.changes.size ?
      '调整 '+plan.changes.size+' 个音符 · 预览前 '+plan.timeRows.length+' 个' : '时间未变化' : ''}</span>
      {ready && result.blockedAt!==undefined && <button onClick={()=>setInspecting(result.blockedAt)}>查看同通道消息…</button>}
      <button onClick={back}>返回事件表</button>
      <button className="primary" disabled={!canCommit} onClick={()=>{
        if (canCommit && plan) try {retime(source,plan,accepted===plan);} catch(e){setError(message(e));}
      }}>应用时间</button>
    </div>
  </div>;
}
