import { useMemo, useState } from 'react';
import { planSustain, type SustainPlan } from '../core/sustain-conversion';
import { noteName } from '../core/instruments';
import { inspectSustain, type SustainReport } from '../core/sustain';
import type { ShapeSource } from '../core/note-shape';
import './SustainPanel.css';

interface Props {
  source:ShapeSource; format:(tick:number)=>string; close:()=>void;
  apply:(plan:SustainPlan,accepted:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function SustainPanel({source,format,close,apply}: Props) {
  const [accepted,setAccepted]=useState<SustainPlan>();
  const [error,setError]=useState('');
  const result=useMemo(()=>{
    try {return {report:inspectSustain(source)};} catch(e) {return {error:message(e)};}
  },[source]);
  const report=result.report;
  const check=useMemo(()=>{
    if (!report?.held.length) return {};
    try {return {plan:planSustain(report)};} catch(e) {return {error:message(e)};}
  },[report]);
  const plan=check.plan;
  return <form className="note-release sustain-panel" onSubmit={e=>{
    e.preventDefault();
    if (plan && accepted===plan) try {apply(plan,true);} catch(e) {setError(message(e));}
  }}>
    <p>按 MIDI 通道检查整首工程。松键时若踏板仍踩下，声音通常延续到松踏板。这里按 CC64 开关估算，不延长原版音符盒采样。</p>
    {result.error && <p role="alert">{result.error}</p>}
    {report && <SustainPreview report={report} format={format}/>}
    {(error || check.error) && <p role="alert">{error || check.error}</p>}
    {plan && <label className="release-warning">
      <input type="checkbox" aria-label="确认移除对应的踏板消息" checked={accepted===plan}
        onChange={e=>setAccepted(e.target.checked?plan:undefined)}/>
      延长 {plan.changes.size} 个音符，并移除 {plan.pedalEvents.size} 条对应 CC64。原始 MIDI 资源保留，踏板共鸣音色可能改变。
    </label>}
    <div className="shape-actions">
      <span>{plan?'可一步撤销':'仅检查 · 不改音符和踏板'}</span>
      <button type="button" onClick={close}>关闭</button>
      <button type="submit" className="primary" disabled={!plan || accepted!==plan}>踏板转时值</button>
    </div>
  </form>;
}

function SustainPreview({report:r,format}:{report:SustainReport;format:Props['format']}) {
  const first=r.held.find(n=>n.repeatAt!==undefined);
  return <>
    <p role="status">{r.channels} 个通道 · {r.count} 条 CC64 · {r.spans.length} 段踩踏影响选区
      {r.held.length ? ' · 延音 '+r.held.length+' 个' : ' · 未发现延音'}</p>
    {!!r.uncertain.size && <p role="alert">
      通道 {[...r.uncertain].map(v=>v+1).sort((a,b)=>a-b).join('、')} 含其它保持或复位事件，或同刻收放次序不明。下表仅供参考。</p>}
    {!!r.others && <p className="shape-warning">这些踏板段还影响 {r.others} 个未选音符，包括卷帘外的声部。</p>}
    {!!r.incomplete && <p className="shape-warning">{r.incomplete} 个选中音符之后没有松踏板事件，无法确定尾音。</p>}
    {first && <p className="shape-warning">{r.collisions} 个延音在松踏板前同键重触。首处：通道 {first.hit.channel+1}
      {' · MIDI '+first.hit.note.midi+' · '+format(first.repeatAt!)+'（tick '+first.repeatAt+'）'}。</p>}
    {!!r.held.length && <div className="shape-ends sustain-rows" aria-label="踏板延音预览" tabIndex={0}>
      <div><span>轨道 · 音高</span><span>通道</span><span>松键 → 松踏板（tick）</span></div>
      {r.held.slice(0,100).map(({hit,release,span},i)=>{
        const label=hit.track.name+' · '+noteName(hit.note.midi);
        return <div key={i}><span title={label}>{label}</span><span>{hit.channel+1}</span>
          <span>{release} → {span.up?.at ?? '未松开'}</span></div>;
      })}
      {r.held.length>100 && <p>预览前 100 个；统计包含全部选中音符。</p>}
    </div>}
  </>;
}
