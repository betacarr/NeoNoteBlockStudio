import { useMemo, useState } from 'react';
import { ArrowsLeftRight } from '@phosphor-icons/react';
import { createMeterMap } from '../core/meter';
import type { MultiRoll } from '../core/multi-roll';
import { openShapeSource, planNoteShape, type Curve, type RampPoint, type ShapePlan, type ShapeSource } from '../core/note-shape';
import { reviewShapeOutput } from '../core/note-shape-output';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import { attackTicks, type VelocityAnchor } from '../core/velocity-contour';
import { VelocityCompare } from './VelocityCompare';
import type { PhraseOutput } from './usePhrasePlayback';
import { DynamicsFields, originalDynamics, dynamicsCommand } from './DynamicsFields';
import { VelocityContour } from './VelocityContour';
import { ChordStrumForm } from './ChordStrumForm';
import { ScaleQuantizeForm } from './ScaleQuantizeForm';
import type { TimeShapePlan } from '../core/note-time-shape';
import { DurationPanel } from './NoteArticulationForm';
import type { ArticulationPlan } from '../core/note-articulation';
import type { ReleasePlan } from '../core/note-release';
import type { SustainPlan } from '../core/sustain-conversion';
import type { ScalePlan } from '../core/scale-quantize';
import type { StrumPlan } from '../core/chord-strum';
import type { ShapeStart, ShapePage } from '../core/command-search';
import './NoteShapeEditor.css';

interface Props {
  initial?:ShapeStart;
  output:PhraseOutput;
  project: Project; playhead: number; primaryId: string; ids: ReadonlySet<string>; visible: ReadonlySet<string>; roll?: MultiRoll;
  close: () => void; apply: (plan: ShapePlan | StrumPlan | ScalePlan | ReleasePlan | ArticulationPlan | SustainPlan | TimeShapePlan, accepted?:boolean) => void;
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function NoteShapeEditor(props: Props) {
  const [load] = useState(() => {
    try { return {source:openShapeSource(props.project,props.primaryId,props.ids,props.visible,props.roll)}; }
    catch (e) { return {error:message(e)}; }
  });
  const s=load.source;
  const stale=s && (s.project!==props.project || s.primary.id!==props.primaryId || s.roll!==props.roll ||
    s.ids.size!==props.ids.size || [...s.ids].some(id=>!props.ids.has(id)) ||
    s.selected.some(hit=>!props.visible.has(hit.track.id)));
  return <Modal title="音符整形" onClose={props.close}>
    {s && !stale ? <ShapeForm initial={props.initial} source={s} visible={props.visible} output={props.output} playhead={props.playhead} close={props.close} apply={props.apply}/> :
      <div className="modal-body">
        <p role="alert">{load.error || '工程或选区已变化，请重新打开。'}</p>
        <div className="button-row end"><button onClick={props.close}>关闭</button></div>
      </div>}
  </Modal>;
}

function ShapeForm({source:s,playhead,close,apply,visible,output,initial}: Pick<Props,'initial'|'close'|'apply'|'playhead'|'visible'|'output'> & {source:ShapeSource}) {
  const [mode,setMode]=useState<ShapePage>(initial?.mode??'ramp');
  const [ticks]=useState(()=>attackTicks(s.selected));
  const [anchors,setAnchors]=useState<VelocityAnchor[]>(()=>ticks.length<2 ? [] :
    [{tick:ticks[0],delta:0},{tick:ticks[ticks.length-1],delta:0}]);
  const [contourStatus,setContourStatus]=useState('');
  const [dynamics,setDynamics]=useState(originalDynamics);
  const [start,setStart]=useState('-20'), [end,setEnd]=useState('0');
  const [curve,setCurve]=useState<Curve>('linear');
  const [gap,setGap]=useState(String(Math.max(1,Math.round(s.project.ppq/120))));
  const [following,setFollowing]=useState<'roll'|'selected'>('roll');
  const [confirmed,setConfirmed]=useState<ShapePlan>();
  const [error,setError]=useState('');
  const meter=useMemo(()=>createMeterMap(s.project),[s]);
  const result=useMemo(()=>{
    try {
      if (mode==='strum' || mode==='scale' || mode==='release') return {plan:undefined,error:undefined};
      if (mode==='ramp' && (!start.trim() || !end.trim())) throw new Error('请填写首尾力度增减量。');
      if (mode==='dynamics') return {plan:planNoteShape(s,dynamicsCommand(dynamics))};
      if (mode==='contour') return {plan:planNoteShape(s,{kind:'contour',points:anchors})};
      const plan=planNoteShape(s,mode==='ramp' ?
        {kind:'ramp', start:Number(start)/100, end:Number(end)/100, curve} :
        {kind:'trim', gap:Number(gap), following});
      return {plan,warnings:reviewShapeOutput(plan)};
    } catch (e) { return {error:message(e)}; }
  },[s,mode,start,end,curve,gap,following,anchors,dynamics]);
  const plan=result.plan;
  const needsCheck=!!result.warnings?.length && confirmed!==plan;
  const canApply=plan && plan.changes.size>0 && !contourStatus && !needsCheck;
  const select=(next:typeof mode)=>{if (next!==mode) {setMode(next);setError('');setContourStatus('');}};
  const tabs=<div className="shape-nav">
      <button type="button" aria-pressed={mode==='ramp'} onClick={()=>select('ramp')}>力度渐变</button>
      <button type="button" aria-pressed={mode==='contour'} onClick={()=>select('contour')}>多点力度</button>
      <button type="button" title="压缩、扩展、固定与限幅" aria-pressed={mode==='dynamics'} onClick={()=>select('dynamics')}>力度动态</button>
      <button type="button" aria-pressed={mode==='trim'} onClick={()=>select('trim')}>修剪同音重叠</button>
      <button type="button" aria-pressed={mode==='strum'} onClick={()=>select('strum')}>和弦扫弦</button>
      <button type="button" aria-pressed={mode==='scale'} onClick={()=>select('scale')}>音高量化</button>
      <button type="button" title="收音、连奏、切分、粘合、踏板、时间缩放与音序反转" aria-pressed={mode==='release'} onClick={()=>select('release')}>时值</button>
      <span>{s.clipCount} 个片段 · {s.ids.size} 个音符</span>
    </div>;
  if (mode==='release') return <div className="modal-body note-shape">
    {tabs}<DurationPanel initial={initial?.view} source={s} playhead={playhead} apply={apply} close={close} format={tick=>meter.format(tick)}/>
  </div>;
  if (mode==='scale') return <div className="modal-body note-shape">
    {tabs}<ScaleQuantizeForm source={s} apply={apply} close={close}/>
  </div>;
  if (mode==='strum') return <div className="modal-body note-shape">
    {tabs}<ChordStrumForm source={s} apply={apply} close={close} format={tick=>meter.format(tick)}/>
  </div>;
  return <form className="modal-body note-shape" onChange={()=>setError('')} onSubmit={e=>{
    e.preventDefault();
    if (canApply) try {apply(plan,confirmed===plan);} catch (e) {setError(message(e));}
  }}>
    {tabs}
    {mode==='dynamics' ? <DynamicsFields state={dynamics} change={setDynamics} plan={plan}/> : mode!=='trim' ? <>
      {mode==='ramp' ? <>
      <div className="shape-inputs">
        <label>起点 ±<input aria-label="起点增减百分点" type="number" min={-100} max={100} step={.1} required value={start}
          onChange={e=>setStart(e.target.value)}/></label>
        <button type="button" aria-label="交换首尾力度" title="交换首尾力度" onClick={()=>{setStart(end);setEnd(start);setError('');}}><ArrowsLeftRight size={15}/></button>
        <label>终点 ±<input aria-label="终点增减百分点" type="number" min={-100} max={100} step={.1} required value={end}
          onChange={e=>setEnd(e.target.value)}/></label>
        <select aria-label="渐变曲线" value={curve} onChange={e=>setCurve(e.target.value as Curve)}>
          <option value="linear">线性</option><option value="ease-in">前缓后快</option><option value="ease-out">前快后缓</option>
        </select>
      </div>
      <p>按整段选区的拍点增减力度（百分点），不从每个片段重新起算。同一拍点的音符保留强弱差。</p>
      </> : ticks.length>1 && <VelocityContour ticks={ticks} points={anchors} status={setContourStatus}
        format={tick=>meter.format(tick)} change={values=>{setAnchors(values);setError('');}}/>}
      {plan && <Envelope points={plan.points} format={tick=>meter.format(tick)}/>}
      {!!plan?.clamped && <p className="shape-warning">{plan.clamped} 个起音位置触及力度边界，已限制同刻的增减量，保留原有发声。</p>}
    </> : <>
      <div className="shape-inputs">
        <label>下一音取自
          <select aria-label="同音查找范围" value={following} onChange={e=>setFollowing(e.target.value as typeof following)}>
            <option value="roll">当前卷帘</option><option value="selected">仅选区</option>
          </select>
        </label>
        <label>留白<input aria-label="间隔 tick" type="number" min={1} max={s.project.ppq} step={1} required value={gap} onChange={e=>setGap(e.target.value)}/> tick</label>
      </div>
      <p>仅缩短选中且已重叠的同轨、同音高与同音色音符，保留至少 1 tick 间隔。未选音符只作参照。影响卷帘时值和 MIDI 尾音，不裁剪原版音符盒采样。</p>
      {!!plan?.examples.length && <div className="shape-ends">
        <div><span>起音（小节.拍）</span><span>音高</span><span>结束位置 · tick</span></div>
        {plan.examples.map((item,i)=><div key={i}>
          <span>{meter.format(item.tick)}</span><span>MIDI {item.midi}</span><span>{item.oldEnd} → {item.newEnd}</span>
        </div>)}
      </div>}
      {!!result.warnings?.length && <div>
        <p className="shape-warning">{result.warnings.join(' ')}</p>
        <label><input type="checkbox" checked={confirmed===plan}
          onChange={e=>setConfirmed(e.target.checked ? plan : undefined)}/> 已核对同音修剪提示</label>
      </div>}
      {!!plan?.tails && <p className="shape-warning">含 {plan.tails} 个原本越过片段末端的尾音。</p>}
      {!!plan?.tight && <p className="shape-warning">{plan.tight} 个位置短于所需间隔，未修剪。可尝试减小留白。</p>}
      {!!plan?.unisons && <p>保留 {plan.unisons} 处同刻叠音。</p>}
      {!!plan?.drum && <p>鼓组由映射决定时值，跳过 {plan.drum} 个触发音。</p>}
    </>}
    {!contourStatus && plan && plan.command.kind!=='trim' && <VelocityCompare plan={plan} visible={visible} output={output}/>}
    {!!s.silent && <p>保留 {s.silent} 个原本静默的音符。</p>}
    {contourStatus && contourStatus!=='drag' && <p role="alert">{contourStatus}</p>}
    {(error || result.error) && <p role="alert">{error || result.error}</p>}
    <div className="shape-actions">
      <span role="status">{contourStatus ? (contourStatus==='drag'?'松手后更新预览':'') :
        needsCheck ? '核对提示后可应用' : plan && (canApply ? '将调整 '+plan.changes.size+' 个音符' :
        mode==='trim' ? '没有需要修剪的同音' : '力度无变化')}</span>
      <button type="button" onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={!canApply}>{mode==='ramp'?'应用渐变':mode==='contour'?'应用曲线':mode==='dynamics'?'应用动态':'应用修剪'}</button>
    </div>
  </form>;
}

/** Bound DOM and SVG path size even for a whole score. One column is the full
 * range of simultaneous attacks in a small horizontal bucket, not one note. */
function Envelope({points,format}:{points:RampPoint[]; format:(tick:number)=>string}) {
  const first=points[0].tick, last=points[points.length-1].tick;
  const columns = new Map<number,RampPoint>();
  for (const point of points) {
    const x=Math.round(104*(point.tick-first)/(last-first)), old=columns.get(x);
    if (!old) columns.set(x,{...point});
    else {
      old.beforeLow=Math.min(point.beforeLow,old.beforeLow);old.beforeHigh=Math.max(point.beforeHigh,old.beforeHigh);
      old.afterLow=Math.min(point.afterLow,old.afterLow);old.afterHigh=Math.max(point.afterHigh,old.afterHigh);
    }
  }
  const edge=(before:boolean)=>[...columns].map(([x,p],i)=>{
    const high=before?p.beforeHigh:p.afterHigh;
    return (i?'L':'M')+(x*4+4)+' '+(104-100*high);
  }).join('');
  const path=(before:boolean)=>[...columns].map(([x,p])=>{
    const low=before?p.beforeLow:p.afterLow, high=before?p.beforeHigh:p.afterHigh;
    return 'M'+(x*4+4)+' '+(105-100*low)+'V'+(104-100*high);
  }).join('');
  return <div className="shape-envelope">
    <div><span>原力度</span><strong>调整后</strong><span className="shape-scale">连线为各起音最高力度</span></div>
    <svg role="img" aria-label="选区力度预览" viewBox="0 0 424 110" preserveAspectRatio="none">
      <path d="M4 5H420M4 55H420M4 105H420" stroke="var(--border-subtle)"/>
      <path d={edge(true)} fill="none" stroke="var(--fg-secondary)" strokeWidth={1} strokeDasharray="3 4" opacity={.6}/>
      <path d={edge(false)} fill="none" stroke="var(--fg-primary)" strokeWidth={1.25} opacity={.65}/>
      <path d={path(true)} fill="none" stroke="var(--fg-secondary)" strokeWidth={4} strokeLinecap="round" opacity={.64}/>
      <path d={path(false)} fill="none" stroke="var(--fg-primary)" strokeWidth={3.5} strokeLinecap="round"/>
    </svg>
    <div><span>{format(first)}</span><span>{points.length} 个起音位置</span><span>{format(last)}</span></div>
  </div>;
}
