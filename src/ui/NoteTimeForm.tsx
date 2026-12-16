import { useMemo, useState } from 'react';
import { noteName } from '../core/instruments';
import { planTimeShape, type TimeShapePlan } from '../core/note-time-shape';
import type { ShapeSource } from '../core/note-shape';

interface Props {
  reverse:boolean;source:ShapeSource;format:(tick:number)=>string;
  apply:(plan:TimeShapePlan,accepted:boolean)=>void;close:()=>void;
}
const explain=(e:unknown)=>e instanceof Error?e.message:String(e);

export function NoteTimeForm({source,format,apply,close,reverse}:Props) {
  const [mirror,setMirror]=useState<'starts'|'spans'>('starts');
  const [percent,setPercent]=useState('100'),[hold,setHold]=useState(false);
  const [confirmed,setConfirmed]=useState<TimeShapePlan>(),[error,setError]=useState('');
  const result=useMemo(()=>{
    try {
      if (reverse) return {plan:planTimeShape(source,{kind:'reverse',mirror})};
      if (!percent.trim()) throw new Error('请填写时长比例。');
      const permille=Number(percent)*10;
      return {plan:planTimeShape(source,{kind:'stretch',permille,holdLength:hold})};
    } catch(e) {return {error:explain(e)};}
  },[source,percent,hold,reverse,mirror]);
  const {plan}=result;
  const ready=!!plan?.changes.size && (!plan.warnings.length || confirmed===plan);
  return <form className="note-release" onChange={()=>setError('')} onSubmit={e=>{
    e.preventDefault();
    if (ready) try { apply(plan,confirmed===plan); } catch(e) {setError(explain(e));}
  }}>
    {reverse ? <>
      <div className="shape-inputs">
        <label>反转方式<select aria-label="反转方式" value={mirror} onChange={e=>setMirror(e.target.value as typeof mirror)}>
          <option value="starts">按起音 · 保持和弦</option><option value="spans">按完整时值 · 镜像首尾</option>
        </select></label>
      </div>
      <p>{mirror==='starts'?'首、末起音互换，同刻的音仍一起响。':'从首个起音到最后收音，完整翻转每个音符的位置。'}
        时值、力度、音色和音高保持不变。只反转音符排列，不倒放采样。</p>
    </> : <>
    <div className="shape-inputs">
      <label>时长比例<input aria-label="时长比例" type="number" required min={25} max={400} step={.1}
        value={percent} onChange={e=>setPercent(e.target.value)}/>%</label>
      <div className="release-presets">{[50,100,200].map(value=>
        <button type="button" key={value} aria-pressed={Number(percent)===value}
          onClick={()=>{setError('');setPercent(String(value));}}>
          {value===50?'双速':value===200?'半速':'原速'}
        </button>)}</div>
      <select aria-label="收音方式" value={hold?'keep':'scale'} onChange={e=>setHold(e.target.value==='keep')}>
        <option value="scale">同步缩放时值</option><option value="keep">保持原时值</option>
      </select>
    </div>
    <p>所有片段共用第一个选中起音为锚点。50% 表示双速，200% 表示半速。仅调整音符，不改曲速、片段边界和音频。</p>
    </>}
    {(error||result.error) && <p role="alert">{error||result.error}</p>}
    {plan && <>
      {!!plan.timeRows.length && <div className="shape-ends release-rows" aria-label={reverse?'音序反转预览':'时间缩放预览'}>
        <div><span>轨道 · 音高</span><span>原起音</span><span>新起音</span><span>时值 · tick</span></div>
        {plan.timeRows.map((r,i)=><div key={i}>
          <span title={r.name+' · '+noteName(r.midi)}>{r.name} · {noteName(r.midi)}</span>
          <span title={format(r.before)}>{r.before}</span><span title={format(r.after)}>{r.after}</span>
          <span>{r.oldLength} → {r.newLength}</span>
        </div>)}
      </div>}
      <p role="status">{reverse?'原起点':'锚点'} {format(plan.first)} · 选区跨度 {plan.oldSeconds.toFixed(3)} → {plan.seconds.toFixed(3)} 秒
        {plan.rounded>0 && ' · '+plan.rounded+' 个时间点取整至 tick'}
        {plan.muted>0 && ' · 含 '+plan.muted+' 个静音音符'}
        {source.silent>0 && ' · 零力度 '+source.silent+' 个原位保留'}</p>
      {!!(plan.off8 || plan.off12) && <p>移动后未对齐 NBS 网格的起音：8 格/拍 {plan.off8} 个，12 格/拍 {plan.off12} 个。不会自动量化。</p>}
      {!!plan.warnings.length && <label className="release-warning">
        <input type="checkbox" checked={confirmed===plan} onChange={e=>setConfirmed(e.target.checked?plan:undefined)}/>
        <span>{plan.warnings.join(' ')} 已核对时间变换</span>
      </label>}
    </>}
    <div className="shape-actions">
      <span>{plan?.changes.size?'将调整 '+plan.changes.size+' 个音符'+(plan.changes.size>4?'（预览前 4 个）':''):plan?'时间无变化':''}</span>
      <button type="button" onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={!ready}>{reverse?'应用反转':'应用缩放'}</button>
    </div>
  </form>;
}
