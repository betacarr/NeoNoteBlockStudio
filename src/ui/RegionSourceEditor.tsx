import { useState } from 'react';
import type { Project } from '../core/types';
import { createMeterMap } from '../core/meter';
import { planRegionSourceEdit, type RegionSourcePlan, type RegionSourceMode } from '../core/region-source-edit';
import { Modal } from './Modal';
import './RegionSourceEditor.css';

interface Props {
  project:Project; ids:ReadonlySet<string>; mode:RegionSourceMode; filter:string;
  close:()=>void; apply:(plan:RegionSourcePlan)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
export function RegionSourceEditor({project,ids,mode,filter,close,apply}:Props) {
  const [load]=useState(()=>{
    try {
      const plan=planRegionSourceEdit(project,ids,mode,filter);
      const meter=createMeterMap(project);
      const sample=plan.targets.slice(0,8).map(t=>({
        id:t.region.id,name:t.trackName+' · '+(t.region.name || t.pattern.name),
        start:meter.format(t.region.start),end:meter.format(t.region.start+t.region.length),
      }));
      return {plan,sample};
    } catch(e) {return {error:message(e)};}
  });
  const [error,setError]=useState('');
  const p=load.plan;
  const expand=mode==='expand', title=expand ? '展开片段循环' : '原位解除共享';
  const stale=p && (p.project!==project || p.filter!==filter || p.ids!==ids || p.mode!==mode);
  const problem=stale ? '工程或选区已变化，请重新打开。' : load.error || error;
  return <Modal title={title} onClose={close}>
    <div className="modal-body source-edit">
      {p && !stale && <>
        <p>{expand ? '把片段内实际触发的各遍写成可逐音修改的独立音符，关闭所选片段的循环。不会改动标尺上的局部循环。' :
          '解除所选片段与其它片段的音符源共享。保留裁剪范围外的内容、控制消息和原有循环开关。'}</p>
        <section role="status">
          <b>{p.targets.length} 个片段 · {expand ? '增加 '+p.added+' 个独立音符' : '新建 '+p.newPatterns+' 个音符源'}</b>
          {expand && <p>范围内 {p.starts} 次起音 · 保留 {p.tails} 个越界尾音、{p.hidden} 个裁剪区外的原音符</p>}
          {load.sample?.map(row=><div key={row.id}>
            <span title={row.name}>{row.name}</span>
            <span>{row.start} 至 {row.end}</span>
          </div>)}
          {p.targets.length>8 && <p>另有 {p.targets.length-8} 个片段</p>}
        </section>
        {!!p.untouched && <p>另有 {p.untouched} 个所选片段{expand?'没有片段循环':'已是独立音符源'}，保持原样。</p>}
        {!!p.unchangedAliases && <p>其余关联副本保持原样（{p.unchangedAliases} 个）。</p>}
        <p>不移动片段和轨道，不改变速度、拍号或音符时值。整个操作可一步撤销。</p>
      </>}
      {problem && <p role="alert">{problem}</p>}
      <div className="button-row end">
        <button type="button" onClick={close}>{problem?'关闭':'取消'}</button>
        <button type="button" className="primary" disabled={!p || !!problem}
          onClick={()=>{if (p && !problem) try {apply(p);} catch(e){setError(message(e));}}}>{title}</button>
      </div>
    </div>
  </Modal>;
}
