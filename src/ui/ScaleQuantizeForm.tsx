import { useMemo, useState } from 'react';
import { noteName } from '../core/instruments';
import type { ShapeSource } from '../core/note-shape';
import { SCALES, planScaleQuantize, scaleOffsets, type ScaleCommand, type ScalePlan } from '../core/scale-quantize';
import './ScaleQuantizeForm.css';

const names=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
interface Props { source:ShapeSource; apply:(plan:ScalePlan,accepted:boolean)=>void; close:()=>void }
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function ScaleQuantizeForm({source,apply,close}:Props) {
  const [cmd,set]=useState<ScaleCommand>({root:0,scale:'major',tie:'up'});
  const [accepted,setAccepted]=useState(false);
  const [error,setError]=useState('');
  const change=(patch:Partial<ScaleCommand>)=>{
    setAccepted(false);setError('');set(previous=>({...previous,...patch}));
  };
  const result=useMemo(()=>{
    try { return {plan:planScaleQuantize(source,cmd)}; }
    catch (e) {return {error:message(e)};}
  },[source,cmd]);
  const plan=result.plan, offsets=scaleOffsets(cmd);
  const ready=!!plan?.changes.size && (!plan.warnings.length || accepted);
  return <form className="scale-quantize" onSubmit={event=>{
    event.preventDefault();
    if (plan && ready) try { apply(plan,accepted); } catch (e) { setError(message(e)); }
  }}>
    <div className="shape-inputs">
      <label>主音
        <select aria-label="主音" value={cmd.root} onChange={e=>change({root:Number(e.target.value)})}>
          {names.map((v,i)=><option key={v} value={i}>{v}</option>)}
        </select>
      </label>
      <label>音阶
        <select aria-label="音阶" value={cmd.scale} onChange={e=>change({scale:e.target.value as ScaleCommand['scale']})}>
          {Object.entries(SCALES).map(([id,s])=><option key={id} value={id}>{s.name}</option>)}
        </select>
      </label>
      <label>等距时
        <select aria-label="等距方向" value={cmd.tie} onChange={e=>change({tie:e.target.value as ScaleCommand['tie']})}>
          <option value="up">向上</option><option value="down">向下</option>
        </select>
      </label>
    </div>
    <div className="scale-steps" role="list" aria-label="目标音阶">
      {names.map((name,i)=><span key={name} role="listitem" data-member={offsets[i]===0}
        aria-label={offsets[i]===0?name+' 保留':name+' → '+names[(i+offsets[i]+12)%12]}>
        <b>{name}</b><small>{offsets[i]===0 ? '·' : (offsets[i]>0?'+':'')+offsets[i]}</small>
      </span>)}
    </div>
    <p>把所选音符移到最近的音阶内琴键，等距时才按选定方向取舍。不改变节奏、力度或微调。</p>
    {plan && <>
      <div role="status">改动 {plan.changes.size} · 已在音阶 {plan.unchanged} · 保留打击乐 {plan.drums} · 静默 {source.silent}</div>
      {!!plan.pitchRows.length && <div className="scale-preview" role="list" aria-label="音高变化预览" tabIndex={0}>
        {plan.pitchRows.map(row=><div key={row.midi} role="listitem">
          <span>{noteName(row.midi)} ({row.midi}) → {noteName(row.target)} ({row.target})</span>
          <span>× {row.count}</span>
        </div>)}
      </div>}
      {!!plan.warnings.length && <>
        <p className="shape-warning">{plan.warnings.join(' ')}</p>
        <label className="scale-ack"><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>已核对提示，保留原有设置</label>
      </>}
    </>}
    {(result.error || error) && <p role="alert">{result.error || error}</p>}
    <div className="shape-actions">
      <button type="button" onClick={close}>取消</button>
      <button className="primary" type="submit" disabled={!ready}>应用音高量化</button>
    </div>
  </form>;
}
