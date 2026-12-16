import { useMemo, useState } from 'react';
import type { MultiRoll } from '../core/multi-roll';
import {
  MUTE_STATES, type MuteState, NOTE_TIMES, noteScopeSource, planNoteSelection, type NoteTime, type NoteRule, type RangeIssue, type NoteScope, type NoteScopeSource, type SelectionMode,
} from '../core/note-filter';
import { noteName } from '../core/instruments';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './NoteFilterEditor.css';

interface Props {
  initial?:NoteRule['kind'];
  project:Project; primaryId:string; ids:ReadonlySet<string>; editable:ReadonlySet<string>; roll?:MultiRoll;
  previous?:ReadonlySet<string>; close:()=>void;
  apply:(source:NoteScopeSource, selection:ReadonlySet<string>, restore:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function NoteFilterEditor(props:Props) {
  const [load]=useState(()=>{
    try { return {source:noteScopeSource(props.project,props.primaryId,props.ids,props.editable,props.roll), editable:props.editable}; }
    catch(e) { return {error:message(e)}; }
  });
  const s=load.source;
  const stale=s && (s.project!==props.project || s.input!==props.ids || s.roll!==props.roll ||
    s.primary.id!==props.primaryId || props.editable!==load.editable);
  return <Modal title="按条件选择音符" onClose={props.close}>
    {s && !stale ? <FilterForm initial={props.initial} source={s} editable={props.editable} apply={props.apply} previous={props.previous} close={props.close}/> :
      <div className="modal-body">
        <p role="alert">{load.error || '工程或卷帘选区已变化，请重新打开。'}</p>
        <div className="button-row end"><button onClick={props.close}>关闭</button></div>
      </div>}
  </Modal>;
}

function FilterForm({source:base,editable,apply,previous,close,initial}:Pick<Props,'initial'|'apply'|'previous'|'close'|'editable'> & {source:NoteScopeSource}) {
  const [kind,setKind]=useState<NoteRule['kind']>(()=>initial??(base.selected.length===1 ? 'pitch' : 'highest'));
  const [state,setState]=useState<MuteState>('note');
  // Existing selectors intentionally exclude true zero-velocity events.
  // Rebuild only for this inspection, on the same ownership/visibility snapshot.
  const inspect=kind==='mute-state';
  const complete=useMemo(()=>{
    if (!base.skipped.silent || (!inspect && !previous?.size && !base.input.size)) return {source:base};
    try { return {source:noteScopeSource(base.project,base.primary.id,base.input,editable,base.roll,true)}; }
    catch(e) {return {source:base,error:message(e)};}
  },[base,editable,inspect,previous]);
  const s=inspect ? complete.source : base;
  const [scope,setScope]=useState<NoteScope>(s.roll?'roll':'primary');
  const [mode,setMode]=useState<SelectionMode>('replace');
  const [time,setTime]=useState<NoteTime>('all');
  const cycle=s.project.cycle;
  const [single,setSingle]=useState(false);
  const [issue,setIssue]=useState<RangeIssue>('outside');
  const [duration,setDuration]=useState({min:'0',max:String(Math.max(1,Math.round(s.project.ppq/16)))});
  const [range,setRange]=useState({low:'0',high:'127',soft:'0',loud:'100'});
  const [error,setError]=useState('');
  const result=useMemo(()=>{
    try {
      if (kind==='range' && Object.values(range).some(value=>!value.trim())) throw new Error('请填写完整的音高和力度范围。');
      if (kind==='duration' && (!duration.min.trim() || !duration.max.trim())) throw new Error('请填写完整的时值范围。');
      if (complete.error) throw new Error(complete.error);
      if (!inspect && scope==='selection' && !s.selected.length && complete.source.selected.length)
        throw new Error('所选全为零力度音符。请切回「静音状态与零力度」，或更换筛选范围。');
      const rule:NoteRule = kind==='mute-state' ? {kind,state} : kind==='block-range' ? {kind,issue} : kind==='duration' ? {kind,min:Number(duration.min),max:Number(duration.max)} :
        kind==='range' ?
        {kind,low:Number(range.low),high:Number(range.high),soft:Number(range.soft),loud:Number(range.loud)} :
        kind==='highest' || kind==='lowest' ? {kind,includeSingle:single} : {kind};
      const plan=planNoteSelection(s,{rule,mode,scope,time});
      // Zeroes are not candidates in other modes. Do not lose a previous
      // explicit selection of them on add/subtract or when restoring.
      if (!inspect && mode!=='replace' && complete.source!==base) {
        const next=new Set(plan.next);
        for (const {note} of complete.source.selected) if (!note.velocity) next.add(note.id);
        return {plan:{...plan,next,changed:next.size!==s.input.size || [...next].some(id=>!s.input.has(id))}};
      }
      return {plan};
    } catch(e) {return {error:message(e)};}
  },[s,kind,mode,scope,single,range,time,duration,issue,inspect,complete,state]);
  const plan=result.plan;
  const pitchList=useMemo(()=>{
    const values=[...new Set(s.selected.map(h=>h.note.midi))].sort((a,b)=>a-b);
    return values.length>6 ? values.length+' 个音高' : values.map(v=>noteName(v)+' ('+v+')').join('、');
  },[s]);
  const writable=plan && plan.changed && plan.matched>0;
  const chord=kind==='highest' || kind==='lowest';
  const active=s.roll?.primary;
  function bound(key:keyof typeof range,label:string,max:number) {
    return <input aria-label={label} type="number" min={0} max={max} step={max===100 ? .1 : 1} required value={range[key]}
      onChange={e=>setRange({...range,[key]:e.target.value})}/>;
  }
  const skipped=Object.values(s.skipped).reduce((sum,count)=>sum+count,0);
  return <form className="modal-body note-filter" onChange={()=>setError('')} onSubmit={e=>{
    e.preventDefault();
    if (writable) try {apply(complete.source,plan.next,false);} catch(e){setError(message(e));}
  }}>
    <div className="filter-line">
      <label>范围<select aria-label="筛选范围" value={scope} onChange={e=>setScope(e.target.value as NoteScope)}>
        {s.roll && <option value="roll">卷帘中的可编辑片段（{s.clips}）</option>}
        <option value="primary">{s.roll?'当前写入片段':'当前片段'}</option>
        <option value="selection" disabled={!s.selected.length}>仅已选的 {s.selected.length} 个音符</option>
      </select></label>
      <select aria-label="选区操作" value={mode} onChange={e=>setMode(e.target.value as SelectionMode)}>
        <option value="replace">替换选区</option><option value="add">加入选区</option><option value="subtract">从选区扣除</option>
      </select>
    </div>
    {cycle && <>
      <div className="filter-line">
        <label>时间<select aria-label="音符时间范围" value={time} onChange={e=>setTime(e.target.value as NoteTime)}>
          {Object.entries(NOTE_TIMES).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <span title={'tick ['+cycle.start+', '+cycle.end+')'}>
          {s.meter.format(cycle.start)} → {s.meter.format(cycle.end)}{!cycle.enabled && ' · 循环已关闭'}
        </span>
      </div>
      {time!=='all' && <p>左边界起音在内，右边界起音在外。跨界按原始时值判断，恰好在边界收音不算跨过。</p>}
    </>}
    {scope==='primary' && active && <p className="filter-owner">{active.track.name} · {active.region.name || active.pattern.name} · {s.meter.format(active.region.start)}</p>}
    <div className="filter-line">
      <label>条件<select aria-label="音符条件" value={kind} onChange={e=>setKind(e.target.value as NoteRule['kind'])}>
        <option value="any">不限音高和力度</option>
        <option value="highest">各和弦最高音</option>
        <option value="lowest">各和弦最低音</option>
        <option value="pitch">与参考音符同音高</option>
        <option value="position">与参考音符同小节位置</option>
        <option value="range">音高和力度范围</option>
        <option value="block-range">超出原版音域</option>
        <option value="duration">时值范围</option>
        <option value="mute-state">静音状态与零力度</option>
        <option value="duplicates">同片段完全重复的副本</option>
        <option value="long-tail">尾音盖住下一同音</option>
      </select></label>
      {chord && <label><input type="checkbox" checked={single} onChange={e=>setSingle(e.target.checked)}/>包含单音</label>}
    </div>
    {inspect && <>
      <div className="filter-line">
        <label>检查<select aria-label="静音状态" value={state} onChange={e=>setState(e.target.value as MuteState)}>
          {Object.entries(MUTE_STATES).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
      </div>
      <p>按设置筛选，不按听感判断。零力度与音符静音彼此独立，切换音符静音不影响片段和轨道。</p>
    </>}
    {chord && <p>在所选范围内，按片段、轨道、音色和完全相同的起音时间分别比较。并列音全部保留，鼓组不参与。</p>}
    {kind==='pitch' && <p>按已选 MIDI 键匹配，普通音、显式鼓通道和不同鼓组的触发键分开比较。{pitchList && '参考：'+pitchList}</p>}
    {kind==='position' && <p>匹配已选音符在编曲时间轴的相同拍号、拍次和拍内 tick，不做自动量化。</p>}
    {kind==='duplicates' && <p>每个片段保留首份，只匹配除 ID 外完全相同的额外副本。不同轨或片段不互相去重。
      {mode==='add' ? '加入选区可能同时选中原音。' : ''}叠音也可能是刻意加厚，筛选不会删除音符。</p>}
    {kind==='long-tail' && <p>在所选范围内找同轨、同音色、同键和微调的下一次起音，再按时间筛前音。末端相接或同时起音不算重叠，映射鼓组跳过。</p>}
    {kind==='block-range' && <>
      <div className="filter-line">
        <label>检查<select aria-label="音域问题" value={issue} onChange={e=>setIssue(e.target.value as RangeIssue)}>
          <option value="outside">超出当前音色的音符盒范围</option>
          <option value="low">低于音符盒下限</option>
          <option value="high">高于音符盒上限</option>
          <option value="format">超出普通 NBS 键位</option>
        </select></label>
      </div>
      <p>按每个旋律音的实际音色与微调检查；普通 NBS 单独检查原键是否超出 MIDI 21–108。不改音高，不计算效果回声。</p>
      {plan?.rangeInfo && <p>偏低 {plan.rangeInfo.low} · 偏高 {plan.rangeInfo.high} · NBS 键位越界 {plan.rangeInfo.format} · 跳过打击乐 {plan.drum}</p>}
    </>}
    {kind==='duration' && <>
      <div className="filter-bounds duration-bounds">
        <label>时值 (tick)<input aria-label="最短时值" type="number" min={0} step={1} required value={duration.min}
          onChange={e=>setDuration({...duration,min:e.target.value})}/> 至
          <input aria-label="最长时值" type="number" min={0} step={1} required value={duration.max}
            onChange={e=>setDuration({...duration,max:e.target.value})}/></label>
        <button type="button" onClick={()=>setDuration({min:'0',max:'0'})}>仅零时值</button>
      </div>
      <p>含两端。四分音符 = {s.project.ppq} tick，不含踏板延音。</p>
    </>}
    {kind==='range' && <div className="filter-bounds">
      <label>MIDI {bound('low','最低音高',127)} 至 {bound('high','最高音高',127)}</label>
      <label>力度 % {bound('soft','最小力度',100)} 至 {bound('loud','最大力度',100)}</label>
    </div>}
    {plan && <div role="status" className="filter-result">
      <div><b>匹配 {plan.matched} 个音符 · {plan.clips} 个片段</b><span>选中 {complete.source.selected.length} → {plan.matched ? plan.next.size : complete.source.selected.length}</span></div>
      {plan.matched>0 && <span>{s.meter.format(plan.first)} 至 {s.meter.format(plan.last)} · 仅改变选区，不改写工程</span>}
      {!plan.matched && <span>没有匹配项，原选区保持不变。</span>}
      {!!plan.matched && !plan.changed && <span>与当前选区相同。</span>}
    </div>}
    {!!skipped && <p>已跳过：{[
      s.skipped.protected && '锁定或隐藏 '+s.skipped.protected,
      s.skipped.shared && '循环或共享 '+s.skipped.shared,
      s.skipped.cropped && '范围外 '+s.skipped.cropped,
      s.skipped.silent && '零力度 '+s.skipped.silent,
    ].filter(Boolean).join('，')}。</p>}
    {(error || result.error) && <p role="alert">{error || result.error}</p>}
    <div className="filter-actions">
      {previous && <button type="button" onClick={()=>{try{apply(complete.source,previous,true);}catch(e){setError(message(e));}}}>
        恢复筛选前选区</button>}
      <span/>
      <button type="button" onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={!writable}>应用选择</button>
    </div>
  </form>;
}
