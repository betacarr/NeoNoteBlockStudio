import { useMemo, useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { planStrum, type StrumCommand, type StrumPlan } from '../core/chord-strum';
import type { ShapeSource } from '../core/note-shape';
import './ChordStrumForm.css';

interface Props {
  source:ShapeSource;
  apply:(plan:StrumPlan)=>void; close:()=>void; format:(tick:number)=>string;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function ChordStrumForm({source,apply,close,format}:Props) {
  const [direction,setDirection]=useState<StrumCommand['direction']>('alternate');
  const [spacing,setSpacing]=useState<StrumCommand['spacing']>(8);
  const [ticks,setTicks]=useState(String(Math.max(1,Math.round(source.project.ppq/48))));
  const [pairs,setPairs]=useState(false), [holdEnd,setHoldEnd]=useState(false);
  const [error,setError]=useState('');
  const result=useMemo(()=>{
    try { return { plan:planStrum(source,{direction,spacing,ticks:Number(ticks),includePairs:pairs,holdEnd}) }; }
    catch (e) {return {error:message(e)};}
  },[source,direction,spacing,ticks,pairs,holdEnd]);
  const plan=result.plan, ready=!!plan?.changes.size;
  return <form className="strum-form" onChange={()=>setError('')} onSubmit={e=>{
    e.preventDefault();
    if (plan && ready) try {apply(plan);} catch (e) {setError(message(e));}
  }}>
    <div className="shape-inputs">
      <label>方向
        <select value={direction} aria-label="扫弦方向" onChange={e=>setDirection(e.target.value as StrumCommand['direction'])}>
          <option value="alternate">低起 · 交替</option>
          <option value="up">低 → 高</option>
          <option value="down">高 → 低</option>
        </select>
      </label>
      <label>间隔
        <select value={spacing} aria-label="分弦间隔" onChange={e=>setSpacing(e.target.value==='ticks'?'ticks':Number(e.target.value) as 8|12)}>
          <option value={8}>每拍 8 格</option>
          <option value={12}>每拍 12 格</option>
          <option value="ticks">自定 tick</option>
        </select>
      </label>
      {spacing==='ticks' && <label>
        <input type="number" aria-label="自定间隔 tick" min={1} max={source.project.ppq} step={1} required
          value={ticks} onChange={e=>setTicks(e.target.value)}/> tick
      </label>}
    </div>
    <div className="shape-inputs">
      <label>尾音
        <select value={holdEnd?'end':'duration'} aria-label="扫弦尾音" onChange={e=>setHoldEnd(e.target.value==='end')}>
          <option value="duration">保留时值</option>
          <option value="end">固定收音</option>
        </select>
      </label>
      <label className="strum-pairs"><input type="checkbox" checked={pairs} onChange={e=>setPairs(e.target.checked)}/>也处理双音</label>
    </div>
    <p>同一片段、同一音色同时选中至少 {pairs?2:3} 个不同音高才会扫弦。第一音不动，{direction==='alternate'?'每轨按音色交替，跳过单音。':'跳过单音。'}{holdEnd?'延后的音会缩短，收音位置不变。':'延后的音保留原时值，收音一起后移。'}</p>
    {plan && ready && <>
      <Example plan={plan} format={format}/>
      <p>共 {plan.strokes} 个和弦，最长展开 {plan.maxDelay} tick。{plan.doubles>0 && plan.doubles+' 个同音叠层保持同步。'}
        {!!plan.drums && '跳过 '+plan.drums+' 个打击乐音。'}{!!plan.solos && '另有 '+plan.solos+' 个'+(pairs?'单音':'单音或双音')+'未改动。'}
        {!!source.silent && '保留 '+source.silent+' 个静默音。'}</p>
      {!!(plan.collisions8 || plan.collisions12) && <p className="shape-warning">导出 NBS 时，相邻弦可能会同时响：8 格/拍有 {plan.collisions8} 对同格，12 格/拍有 {plan.collisions12} 对同格。MIDI 保留 tick 间隔。</p>}
      {plan.implicitDrums && <p className="shape-warning">选区含自动分配到 MIDI 通道 10 的旋律轨，导出 MIDI 后可能被当作打击乐。</p>}
    </>}
    {plan && !ready && <p>没有符合条件的和弦。请选择同一片段内、同一音色的同时发声音符。鼓组、打击乐和指定的 MIDI 通道 10 不参与扫弦。</p>}
    {(error || result.error) && <p role="alert">{error || result.error}</p>}
    <div className="shape-actions">
      <span role="status">{plan && ready && '将调整 '+plan.changes.size+' 个音符'}</span>
      <button type="button" onClick={close}>取消</button>
      <button type="submit" className="primary" disabled={!ready}>应用扫弦</button>
    </div>
  </form>;
}

function Example({plan,format}:Pick<Props,'format'> & {plan:StrumPlan}) {
  const [index,setIndex]=useState(0);
  const i=Math.min(index,plan.examples.length-1), sample=plan.examples[i];
  const pitches=sample.notes.map(n=>n.pitch), top=Math.max(...pitches), low=Math.min(...pitches);
  const length=sample.notes.at(-1)!.offset, n=sample.notes.length;
  const x=(delta:number)=>26+334*delta/length, y=(pitch:number)=>12+74*(top-pitch)/(top-low);
  return <div className="strum-example">
    <div><strong>{sample.name}</strong><span>{format(sample.tick)} · {n} 音</span>
      {plan.examples.length>1 && <>
        <button type="button" aria-label="上一和弦" disabled={!i} onClick={()=>setIndex(i-1)}><CaretLeft size={14}/></button>
        <span>示例 {i+1}/{plan.examples.length}</span>
        <button type="button" aria-label="下一和弦" disabled={i>=plan.examples.length-1} onClick={()=>setIndex(i+1)}><CaretRight size={14}/></button>
      </>}
    </div>
    <svg role="img" aria-label="扫弦起音预览" viewBox="0 0 408 119">
      <path d="M26 12H396M26 49H396M26 86H396" stroke="var(--border-subtle)"/>
      <path d="M26 4V95M360 4V95" stroke="var(--fg-secondary)" opacity=".48" strokeDasharray="2 3"/>
      <text x="0" y="15">{top}</text><text x="0" y="89">{low}</text>
      {sample.notes.map(({pitch,offset})=><g key={pitch}>
        <title>{'MIDI '+pitch+' · +'+offset+' tick'}</title>
        <rect x={x(offset)} y={y(pitch)-3} width={Math.min(34,214/(n-1))} height={6} rx={2} fill="var(--fg-primary)"/>
      </g>)}
      <text x="26" y="112">首音</text>
      <text x="396" y="112" textAnchor="end">+{length} tick</text>
    </svg>
  </div>;
}
