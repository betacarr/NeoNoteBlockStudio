import { useState } from 'react';
import { createMeterMap } from '../core/meter';
import { planRegionJoin, type RegionJoinPlan } from '../core/region-join';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './RegionSourceEditor.css';

interface Props {
  project:Project; ids:ReadonlySet<string>; filter:string; close:()=>void;
  apply:(plan:RegionJoinPlan,acceptVisibleOnly:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
export function RegionJoinEditor({project,ids,filter,close,apply}:Props) {
  const [load]=useState(()=>{
    try {
      const plan=planRegionJoin(project,ids,filter), meter=createMeterMap(project);
      const sample=plan.rows.slice(0,6).map(row=>({
        id:row.first.id,name:row.trackName,n:row.parts.length,
        start:meter.format(row.first.start),end:meter.format(row.end),
      }));
      return {plan,sample};
    } catch(e){return {error:message(e)};}
  });
  const [accepted,setAccepted]=useState(false),[error,setError]=useState('');
  const p=load.plan, stale=p && (p.project!==project || p.ids!==ids || p.filter!==filter);
  const problem=stale ? '工程或选区已变化，请重新打开。' : load.error || error;
  const allowed=p && !problem && (!p.needsConfirmation || accepted);
  return <Modal title="按轨合并片段" onClose={close}>
    <div className="modal-body source-edit">
      {p && !stale && <>
        <p>每轨生成一个独立片段，沿用该轨最早片段的名称和颜色。保持原位置、空隙和音符时值，不混合不同轨道。</p>
        <section role="status">
          <b>{p.used} 个片段 → {p.rows.length} 个片段 · {p.starts} 次起音</b>
          <p>保留轨内空隙共 {p.gap} tick · {p.overlaps} 个片段重叠 · {p.tails} 个音符跨过原片段尾端</p>
          {load.sample?.map(row=><div key={row.id}>
            <span title={row.name}>{row.name} · {row.n} 合 1</span>
            <span>{row.start} 至 {row.end}</span>
          </div>)}
          {p.rows.length>6 && <p>另有 {p.rows.length-6} 条轨道</p>}
        </section>
        {!!p.remaining && <p>其余 {p.remaining} 条轨道各只选了一个片段，保持原样。</p>}
        {!!(p.shared+p.loops) && <p>共享片段 {p.shared} 个，循环片段 {p.loops} 个。按实际播放范围展开，不影响其它副本。</p>}
        {p.needsConfirmation && <>
          <p>裁剪范围外的原始起音（{p.outside} 个）与和弦范围（{p.outsideChords} 处）不写入新片段。合并后无法通过拉长片段找回，可一步撤销。</p>
          <label className="checkbox"><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>仅保留片段范围内的起音与和弦</label>
        </>}
      </>}
      {problem && <p role="alert">{problem}</p>}
      <div className="button-row end">
        <button type="button" onClick={close}>{problem?'关闭':'取消'}</button>
        <button type="button" className="primary" disabled={!allowed}
          onClick={()=>{if(p && allowed)try{apply(p,accepted);}catch(e){setError(message(e));}}}>按轨合并</button>
      </div>
    </div>
  </Modal>;
}
