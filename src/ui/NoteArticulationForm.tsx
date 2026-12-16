import { useMemo,useState } from 'react';
import { noteName } from '../core/instruments';
import { planArticulation,type SplitCommand,type ArticulationPlan } from '../core/note-articulation';
import type { ShapeSource } from '../core/note-shape';
import type { ReleasePlan } from '../core/note-release';
import type { SustainPlan } from '../core/sustain-conversion';
import { NoteReleaseForm } from './NoteReleaseForm';
import type { TimeShapePlan } from '../core/note-time-shape';
import { NoteTimeForm } from './NoteTimeForm';
import { SustainPanel } from './SustainPanel';
import type { DurationPage } from '../core/command-search';
import './NoteArticulationForm.css';

interface Props {
  initial?:DurationPage;
  source:ShapeSource; playhead:number; format:(tick:number)=>string;
  apply:(plan:ArticulationPlan|ReleasePlan|SustainPlan|TimeShapePlan,accepted:boolean)=>void; close:()=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function DurationPanel(props:Props) {
  const [view,setView]=useState<DurationPage>(props.initial??'release');
  return <>
    <div role="group" aria-label="时值操作" className="duration-tabs">
      <button type="button" aria-pressed={view==='release'} onClick={()=>setView('release')}>收音与连奏</button>
      <button type="button" aria-pressed={view==='split'} onClick={()=>setView('split')}>音符切分</button>
      <button type="button" aria-pressed={view==='glue'} onClick={()=>setView('glue')}>同音粘合</button>
      <button type="button" aria-pressed={view==='sustain'} onClick={()=>setView('sustain')}>延音踏板</button>
      <button type="button" aria-pressed={view==='time'} onClick={()=>setView('time')}>时间缩放</button>
      <button type="button" aria-pressed={view==='reverse'} onClick={()=>setView('reverse')}>音序反转</button>
    </div>
    {view==='time' || view==='reverse' ? <NoteTimeForm key={view} reverse={view==='reverse'} {...props}/> : view==='sustain' ? <SustainPanel {...props}/> : view==='glue' ? <NoteGlueForm {...props}/> : view==='split' ? <NoteArticulationForm {...props}/> : <NoteReleaseForm {...props}/>}
  </>;
}

function NoteGlueForm({source,format,close,apply}:Props) {
  const [accepted,setAccepted]=useState(false), [error,setError]=useState('');
  const result=useMemo(()=>{
    try { return {plan:planArticulation(source,{kind:'glue'})}; }
    catch (e) { return {error:message(e)}; }
  },[source]);
  const plan=result.plan;
  const ready=!!plan?.removed && (!plan.warnings.length || accepted);
  return <form className="note-release" onSubmit={e=>{
    e.preventDefault();
    if (ready) try {apply(plan,accepted);} catch(e) {setError(message(e));}
  }}>
    <p>只粘合同一片段中首尾相接、音高和属性一致的选中音符。不会填补休止、跨片段连接或消除叠音。
      粘合后只保留第一次起音，原版音符盒不会因时值延长而持续发声。</p>
    {(result.error||error) && <p role="alert">{result.error||error}</p>}
    {plan && <>
      {!!plan.cutRows.length && <div className="shape-ends articulation-rows" aria-label="粘合预览">
        <div><span>轨道 · 音高</span><span>起音</span><span>原音数</span><span>保留收音</span></div>
        {plan.cutRows.map((r,i)=><div key={i}>
          <span title={r.track+' · '+noteName(r.midi)}>{r.track} · {noteName(r.midi)}</span>
          <span>{format(r.at)}</span><span>{r.parts}</span><span>{format(r.end)}</span>
        </div>)}
      </div>}
      <p role="status">{plan.changes.size} 个音符合为 {plan.changes.size-plan.removed} 个 · 其余 {plan.skipped} 个不变
        {plan.changes.size-plan.removed>plan.cutRows.length && '（预览前 '+plan.cutRows.length+' 组）'}</p>
      {!!plan.warnings.length && <label className="release-warning">
        <input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>
        <span>{plan.warnings.join(' ')} 已核对，仍然粘合</span>
      </label>}
    </>}
    <div className="shape-actions">
      <span>{plan?.removed ? '将移除 '+plan.removed+' 次起音' : plan ? '没有首尾相接的选中同音' : ''}</span>
      <button type="button" onClick={close}>取消</button>
      <button className="primary" type="submit" disabled={!ready}>应用粘合</button>
    </div>
  </form>;
}

function NoteArticulationForm({source,playhead,format,close,apply}:Props) {
  const {ppq}=source.project;
  const [kind,setKind]=useState<SplitCommand['kind']>('divide');
  const [pieces,setPieces]=useState('2'), [ticks,setTicks]=useState(String(Math.max(1,Math.round(ppq/4))));
  const [accepted,setAccepted]=useState(false), [error,setError]=useState('');
  const change=()=>{setAccepted(false);setError('');};
  const result=useMemo(()=>{
    try {
      const cmd:SplitCommand=kind==='divide' ? {kind,pieces:Number(pieces)}
        : kind==='step' ? {kind,ticks:Number(ticks)} : {kind,tick:playhead};
      return {plan:planArticulation(source,cmd)};
    } catch(e) {return {error:message(e)};}
  },[source,playhead,kind,pieces,ticks]);
  const plan=result.plan;
  const ready=!!plan?.changes.size && (!plan.warnings.length || accepted);
  return <form className="note-release" onSubmit={e=>{
    e.preventDefault();
    if (ready) try {apply(plan,accepted);} catch(e) {setError(message(e));}
  }}>
    <div className="shape-inputs">
      <label>切分方式<select value={kind} onChange={e=>{change();setKind(e.target.value as typeof kind);}}>
        <option value="divide">按份数等分</option>
        <option value="step">固定间距连打</option>
        <option value="cut">在播放头切分</option>
      </select></label>
      {kind==='divide' ? <>
        <div className="release-presets">{[2,3,4,6,8].map(n=>
          <button type="button" key={n} aria-pressed={Number(pieces)===n}
            onClick={()=>{change();setPieces(String(n));}}>{n}</button>)}</div>
        <label>份数<input type="number" min="2" max="64" required step="1" value={pieces}
          onChange={e=>{change();setPieces(e.target.value);}}/></label>
      </> : kind==='step' ? <>
        <div className="release-presets">{[4,8,12].map(grid=>
          <button type="button" key={grid} disabled={ppq%grid!==0} aria-pressed={Number(ticks)===ppq/grid}
            onClick={()=>{change();setTicks(String(ppq/grid));}}>{grid} 格/拍</button>)}</div>
        <label>间距 (tick)<input type="number" min="1" step="1" required value={ticks}
          onChange={e=>{change();setTicks(e.target.value);}}/></label>
      </> : <span>播放头 {format(playhead)}</span>}
    </div>
    <p>切分会重新起音，保留首音位置、力度和最后收音，不拆片段。
      {kind==='step' ? '从各音符起点计算，末段保留不足一个间距的余量。' :
        kind==='cut' ? '只切播放头落在音符内部的位置。' : '按整数 tick 分配余数，不累积误差。'}</p>
    {(result.error||error) && <p role="alert">{result.error||error}</p>}
    {plan && <>
      {!!plan.cutRows.length && <div className="shape-ends articulation-rows" aria-label="切分预览">
        <div><span>轨道 · 音高</span><span>起音</span><span>份数</span><span>新增起音 (tick)</span></div>
        {plan.cutRows.map((r,i)=><div key={i}>
          <span title={r.track+' · '+noteName(r.midi)}>{r.track} · {noteName(r.midi)}</span>
          <span>{format(r.at)}</span><span>{r.parts}</span><span title={r.attacks.join('、')}>{r.attacks.join('、')}{r.parts>4?'…':''}</span>
        </div>)}
      </div>}
      <p role="status">切分 {plan.changes.size} 个 · 保留 {plan.skipped} 个 · 新增 {plan.added} 次起音
        {plan.changes.size>plan.cutRows.length && '（预览前 '+plan.cutRows.length+' 个改动）'}</p>
      {!!plan.warnings.length && <label className="release-warning">
        <input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>
        <span>{plan.warnings.join(' ')} 已核对，仍然切分</span>
      </label>}
    </>}
    <div className="shape-actions">
      <span>{plan?.added ? '切分后选中全部分段' : plan ? '没有可切分的位置' : ''}</span>
      <button type="button" onClick={close}>取消</button>
      <button className="primary" type="submit" disabled={!ready}>应用切分</button>
    </div>
  </form>;
}
