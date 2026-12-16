import { useMemo, useState } from 'react';
import { createMeterMap } from '../core/meter';
import { planNoteRepeat, type NoteRepeatOptions, type NoteRepeatPlan, type NoteRepeatSource } from '../core/note-repeat';
import { MAX_REPEAT_COPIES } from '../core/region-repeat';
import { Modal } from './Modal';
import './RegionSourceEditor.css';
import './RegionRepeatEditor.css';

interface Props extends NoteRepeatSource {
  close:()=>void; apply:(plan:NoteRepeatPlan)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
const whole=(text:string)=>/^\d+$/.test(text)?Number(text):NaN;

export function NoteRepeatEditor(props:Props) {
  const {project,primaryId,editable,ids,roll,overviewCount,close,apply}=props;
  const [source]=useState(()=>({project,primaryId,editable,ids,roll,overviewCount}));
  const [count,setCount]=useState('1'), [interval,setIntervalText]=useState(String(source.project.ppq));
  const [range,setRange]=useState<NoteRepeatOptions['range']>('bars'),[error,setError]=useState('');
  const result=useMemo(()=>{
    try {
      const p=planNoteRepeat(source,{copies:whole(count),range,ticks:whole(interval)});
      const meter=createMeterMap(source.project);
      return {plan:p,from:meter.format(p.first),to:meter.format(p.last)};
    } catch(e){return {error:message(e)};}
  },[source,count,range,interval]);
  const p=result.plan,stale=source.project!==project || source.primaryId!==primaryId || source.editable!==editable ||
    source.ids!==ids || source.roll!==roll || source.overviewCount!==overviewCount;
  const problem=stale ? '工程或选区已变化，请重新打开。' : result.error || error;
  return <Modal title="多次重复音符" onClose={close}>
    <form className="modal-body source-edit" onSubmit={e=>{
      e.preventDefault();
      if (p && !problem) try {apply(p);} catch(e) {setError(message(e));}
    }}>
      <div className="repeat-options">
        <label>新增份数<input type="number" min={1} max={MAX_REPEAT_COPIES} step={1} value={count}
          onChange={e=>{setError('');setCount(e.target.value);}}/></label>
        <label>重复间距<select value={range} onChange={e=>{setError('');setRange(e.target.value as NoteRepeatOptions['range']);}}>
          <option value="bars">所选音符所在小节</option>
          <option value="cycle">标尺循环范围</option>
          <option value="ticks">指定 tick 间距</option>
        </select></label>
        {range==='ticks' && <label>间距 (tick)<input type="number" min={1} step={1} value={interval}
          onChange={e=>{setError('');setIntervalText(e.target.value);}}/></label>}
      </div>
      {range==='ticks' ? <p>四分音符 = {project.ppq} tick。间距从第一声起音算起，不能短于整段。</p> :
        <p>{range==='bars' ? '按包含起音和收音的完整小节平移。' : '按标尺循环长度平移，播放循环开关不变。'}保留段首和段尾的空白。</p>}
      {p && !stale && <section role="status">
        <b>{p.notes.length} 个音符 × {p.options.copies} 份 · 新增 {p.count} 个音符</b>
        <p>{p.rows.size} 轨 · {p.clips} 个原片段 · 每份间隔 {p.step} tick</p>
        <div><span>副本首次起音</span><span>{result.from}</span></div>
        <div><span>副本最晚收音</span><span>{result.to}</span></div>
      </section>}
      {!!p?.silent && <p>选区含 {p.silent} 个静音、零力度或位于静音片段的音符，副本保留这些设置。</p>}
      <p>每个音符都重复在各自的原片段内，不覆盖、不延长、不复制速度。应用前检查同音和 MIDI 路由冲突。</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="button-row end">
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="primary" disabled={!p || !!problem}>重复音符</button>
      </div>
    </form>
  </Modal>;
}
