import { useMemo, useState } from 'react';
import { createMeterMap } from '../core/meter';
import { MAX_REPEAT_COPIES, planRegionRepeat, type RegionRepeatPlan, type RepeatOptions } from '../core/region-repeat';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './RegionSourceEditor.css';
import './RegionRepeatEditor.css';

interface Props {
  project:Project; ids:ReadonlySet<string>; filter:string; close:()=>void;
  apply:(plan:RegionRepeatPlan)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
export function RegionRepeatEditor({project,ids,filter,close,apply}:Props) {
  const [source]=useState(()=>({project,ids,filter}));
  const [count,setCount]=useState('2'), [mode,setMode]=useState<RepeatOptions['mode']>('independent');
  const [range,setRange]=useState<RepeatOptions['range']>('selection'),[error,setError]=useState('');
  const load=useMemo(()=>{
    try {
      const copies=/^\d+$/.test(count) ? Number(count) : NaN;
      const plan=planRegionRepeat(source.project,source.ids,{copies,mode,range},source.filter);
      const meter=createMeterMap(source.project);
      return {plan,from:meter.format(plan.first),to:meter.format(plan.last)};
    } catch(e){return {error:message(e)};}
  },[source,count,mode,range]);
  const p=load.plan, stale=source.project!==project || source.ids!==ids || source.filter!==filter;
  const problem=stale ? '工程或选区已变化，请重新打开。' : load.error || error;
  return <Modal title="多次重复片段" onClose={close}>
    <div className="modal-body source-edit">
      <div className="repeat-options">
        <label>新增份数<input type="number" min={1} max={MAX_REPEAT_COPIES} step={1} value={count}
          onChange={e=>{setError('');setCount(e.target.value);}}/></label>
        <label>重复间距<select value={range} onChange={e=>{setError('');setRange(e.target.value as RepeatOptions['range']);}}>
          <option value="selection">所选片段首尾</option><option value="cycle">标尺循环范围</option>
        </select></label>
        <label>副本类型<select value={mode} onChange={e=>{setError('');setMode(e.target.value as RepeatOptions['mode']);}}>
          <option value="independent">独立副本</option><option value="linked">共享音符源</option>
        </select></label>
      </div>
      {p && !stale && <section role="status">
        <b>{p.originals.length} 个片段 × {p.options.copies} 份 · 新增 {p.count} 个片段</b>
        <p>{p.rows} 轨 · {p.triggers} 次起音 · 每份间隔 {p.step} tick</p>
        <div><span>首个副本起点</span><span>{load.from}</span></div>
        <div><span>最后一个副本终点</span><span>{load.to}</span></div>
      </section>}
      {range==='cycle' && <p>按标尺循环长度整体平移，保留首尾留白。播放循环开关不变。</p>}
      <p>{mode==='linked' ? '修改音符会联动原片段与其它关联副本。可在编曲区用「原位解除共享」单独编辑。' :
        '每个新片段单独保存音符，不会联动原片段。'}</p>
      {!!p?.linkedOwners && <p>选区外还有 {p.linkedOwners} 个片段与原片段共享音符源。</p>}
      {!!p?.loops && <p>保留片段内部的循环；若要逐遍修改，请用「展开片段循环」。</p>}
      <p>不移动现有片段。不复制速度和拍号，副本按目标位置的速度播放。应用前还会检查同音冲突。</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="button-row end">
        <button type="button" onClick={close}>取消</button>
        <button type="button" className="primary" disabled={!p || !!problem}
          onClick={()=>{if(p && !problem)try{apply(p);}catch(e){setError(message(e));}}}>重复片段</button>
      </div>
    </div>
  </Modal>;
}
