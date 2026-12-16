import { useMemo, useState } from 'react';
import { noteName } from '../core/instruments';
import type { ShapeSource } from '../core/note-shape';
import { planReleases, type ReleaseCommand, type ReleasePlan } from '../core/note-release';
import './NoteReleaseForm.css';

interface Props {
  source: ShapeSource; playhead:number; format:(tick:number)=>string;
  apply:(plan:ReleasePlan,accepted:boolean)=>void; close:()=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
const rhythm=[['1/16',.25],['1/8',.5],['附点八分',.75],['1/4',1],['1/2',2]] as const;

export function NoteReleaseForm({source,playhead,format,apply,close}:Props) {
  const {ppq}=source.project;
  const [kind,setKind]=useState<ReleaseCommand['kind']>('fixed');
  const [ticks,setTicks]=useState(String(Math.max(1,Math.round(ppq/2))));
  const [percent,setPercent]=useState('80');
  const [next,setNext]=useState<'following'|'selected'>('following');
  const [reach,setReach]=useState(String(ppq));
  const [gap,setGap]=useState('0'), [shorten,setShorten]=useState(false);
  const [accepted,setAccepted]=useState(false), [error,setError]=useState('');
  const change=()=>{setAccepted(false); setError('');};
  const result=useMemo(()=>{
    try {
      const command:ReleaseCommand = kind==='legato' ?
        {kind,next,gap:gap.trim()?Number(gap):NaN,reach:Number(reach),shorten} : kind==='fixed' ? {kind,ticks:Number(ticks)} : kind==='scale' ?
        {kind,percent:Number(percent)} : kind==='playhead' ? {kind,tick:playhead} : {kind};
      return {plan:planReleases(source,command)};
    } catch(e) {return {error:message(e)};}
  },[source,kind,ticks,percent,playhead,next,gap,reach,shorten]);
  const plan=result.plan;
  const ready=!!plan?.changes.size && (!plan.warnings.length || accepted);
  return <form className="note-release" onSubmit={e=>{
    e.preventDefault();
    if (ready) try {apply(plan,accepted);} catch (e) {setError(message(e));}
  }}>
    <div className="shape-inputs">
      <label>收音方式<select value={kind} onChange={e=>{change();setKind(e.target.value as typeof kind);}}>
        <option value="fixed">统一时值</option>
        <option value="scale">按比例缩放</option>
        <option value="latest">对齐最晚收音</option>
        <option value="playhead">收至播放头</option>
        <option value="legato">连奏</option>
      </select></label>
      {kind==='fixed' ? <>
        <div className="release-presets">{rhythm.map(([label,ratio])=>{
          const amount=ppq*ratio;
          return <button type="button" disabled={!Number.isInteger(amount)} key={label}
            title={Number.isInteger(amount) ? amount+' tick' : '当前工程精度无法精确表示'}
            aria-pressed={Number(ticks)===amount} onClick={()=>{change();setTicks(String(amount));}}>{label}</button>;
        })}</div>
        <label>时值 (tick)<input type="number" min="1" step="1" required value={ticks}
          onChange={e=>{change();setTicks(e.target.value);}}/></label>
      </> : kind==='scale' ? <>
        <div className="release-presets">{[50,75,100,125,200].map(value=>
          <button type="button" aria-pressed={Number(percent)===value} key={value}
            onClick={()=>{change();setPercent(String(value));}}>{value}%</button>)}</div>
        <label>时值 (%)<input type="number" min="1" max="400" step="1" required value={percent}
          onChange={e=>{change();setPercent(e.target.value);}}/></label>
      </> : kind==='legato' ? <label>连至<select value={next} onChange={e=>{change();setNext(e.target.value as typeof next);}}>
        <option value="following">下一次起音（含未选）</option>
        <option value="selected">下一次选中起音</option>
      </select></label> : <span>{kind==='playhead' ? '播放头 '+format(playhead) :
        '选区内可编辑音符的最晚收音'+(plan?.targetEnd!==undefined ? ' '+format(plan.targetEnd) : '')}</span>}
    </div>
    {kind==='legato' && <>
      <div className="shape-inputs">
        <label>最大起音间距 (tick)<input type="number" min="1" step="1" required value={reach}
          onChange={e=>{change();setReach(e.target.value);}}/></label>
        <label>留白 (tick)<input type="number" min="0" step="1" required value={gap}
          onChange={e=>{change();setGap(e.target.value);}}/></label>
        <label className="release-shorten"><input type="checkbox" checked={shorten}
          onChange={e=>{change();setShorten(e.target.checked);}}/>也缩短长音</label>
      </div>
      <p>只连接同轨、同音色的旋律音。同刻和弦共用下一起音，未选音符和最后一组不改。</p>
    </>}
    <p>起音不动。四分音符 = {ppq} tick{kind==='scale'?'，按比例四舍五入至整数 tick':''}。
      时值保存在 NBSX 和 MIDI 中；普通 NBS 不记录时值，原版音符盒不会截断采样。</p>
    {(result.error||error) && <p role="alert">{result.error||error}</p>}
    {plan && <>
      {!!plan.releaseRows.length && <div className="shape-ends release-rows" aria-label="收音变化预览">
        <div><span>轨道</span><span>起音</span><span>音高</span><span>时值 (tick) · 前 → 后</span></div>
        {plan.releaseRows.map((row,i)=><div key={i}><span title={row.track}>{row.track}</span>
          <span>{format(row.at)}</span><span>{noteName(row.midi)}</span><span>{row.before} → {row.after}</span></div>)}
      </div>}
      <p role="status">延长 {plan.longer} · 缩短 {plan.shorter} · 不变 {plan.unchanged}
        {plan.legato && ' · 无后继 '+plan.legato.last+' · 间距过长 '+plan.legato.distant+' · 保留长音 '+plan.legato.sustained}
        {plan.drums>0 && ' · 保留打击乐 '+plan.drums}{plan.triggers>0 && ' · 零时值触发 '+plan.triggers}
        {source.silent>0 && ' · 静音 '+source.silent}
        {plan.changes.size>plan.releaseRows.length && '（预览前 '+plan.releaseRows.length+' 个改动）'}</p>
      {!!plan.warnings.length && <label className="release-warning">
        <input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>
        <span>{plan.warnings.join(' ')} 已核对，保留原设置</span>
      </label>}
    </>}
    <div className="shape-actions">
      <span>{plan?.changes.size ? '将调整 '+plan.changes.size+' 个音符' : plan ? '时值无变化' : ''}</span>
      <button type="button" onClick={close}>取消</button>
      <button className="primary" type="submit" disabled={!ready}>应用时值</button>
    </div>
  </form>;
}
