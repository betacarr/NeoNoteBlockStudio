import { useMemo } from 'react';
import type { ShapePlan } from '../core/note-shape';
import { velocityTransfer, type DynamicsCommand } from '../core/velocity-dynamics';

export const originalDynamics={ratio:'100',pivot:'64',lower:'0',upper:'100'};
type Values=typeof originalDynamics;

export function dynamicsCommand({ratio,pivot,lower,upper}:Values):DynamicsCommand {
  if ([ratio,pivot,lower,upper].some(value=>!value.trim())) throw new Error('请填写完整的动态和限幅参数。');
  return {kind:'dynamics',ratio:Number(ratio)/100,pivot:Number(pivot)/100,lower:Number(lower)/100,upper:Number(upper)/100};
}

export function DynamicsFields({state,change,plan}:{state:Values;change:(next:Values)=>void;plan?:ShapePlan}) {
  const input=(key:keyof Values,label:string,min:number,max:number)=>
    <label><span>{label}</span><input aria-label={'力度'+label} type="number" min={min} max={max} step={.1}
      required value={state[key]} onChange={e=>change({...state,[key]:e.target.value})}/>%</label>;
  return <>
    <div className="shape-inputs shape-dynamics">
      {input('ratio','动态比例',0,200)}
      {input('pivot','中心',1,100)}
      {input('lower','下限',0,100)}
      {input('upper','上限',1,100)}
    </div>
    <p>比例 50% 将强弱差减半，200% 将差距扩大一倍。设为 0% 固定到中心，100% 仅限幅。下限 0% 保留微弱发声。</p>
    {plan && <DynamicsPreview plan={plan}/>}
  </>;
}

function pct(value:number) { return Math.round(1000*value)/10+'%'; }
function range(a:number,b:number) { return pct(a)===pct(b) ? pct(a) : pct(a)+' – '+pct(b); }

function DynamicsPreview({plan}:{plan:ShapePlan}) {
  const data=useMemo(()=>{
    if (plan.command.kind!=='dynamics') return;
    const transfer=velocityTransfer(plan.command);
    let low=1,high=0,lowAfter=1,highAfter=0,muted=0;
    // Up to 101 groups for a 20,000-note selection, not one element per note.
    const groups=new Map<number,{before:number;after:number;count:number}>();
    for (const {note} of plan.source.selected) {
      const before=note.velocity,after=plan.changes.get(note.id)??before;
      low=Math.min(low,before);high=Math.max(high,before);
      lowAfter=Math.min(lowAfter,after);highAfter=Math.max(highAfter,after);
      const bin=Math.round(before*100),point=groups.get(bin);
      if (point) point.count++; else groups.set(bin,{before,after,count:1});
      if (note.muted) muted++;
    }
    const curve=Array.from({length:201},(_,i)=>
      (i?'L':'M')+(5+2*i)+' '+(105-100*transfer(Math.max(.000001,i/200)).value)).join('');
    return {low,high,lowAfter,highAfter,groups,curve,muted};
  },[plan]);
  if (!data) return null;
  return <>
    <div className="shape-envelope">
      <div><span>输入 {range(data.low,data.high)}</span><strong>输出 {range(data.lowAfter,data.highAfter)}</strong></div>
      <svg role="img" aria-label="力度动态映射" viewBox="0 0 410 110" preserveAspectRatio="none">
        <path d="M5 5H405M5 55H405M5 105H405M205 5V105" stroke="var(--border-subtle)" fill="none"/>
        <path d="M5 105L405 5" stroke="var(--fg-secondary)" strokeDasharray="3 4"/>
        <path d={data.curve} fill="none" stroke="var(--fg-primary)" strokeWidth={1.5}/>
        {[...data.groups].map(([i,point])=>
          <circle key={i} cx={5+400*point.before} cy={105-100*point.after}
            r={Math.min(4.5,2.5+Math.log2(point.count)*.45)} fill="var(--fg-primary)">
            <title>{pct(point.before)} → {pct(point.after)} · 约 {point.count} 个音符</title>
          </circle>)}
      </svg>
      <div><span>横轴：输入力度</span><span>虚线：原值</span><span>纵轴：输出力度</span></div>
    </div>
    {!!plan.clamped && <p className="shape-warning">{plan.clamped} 个音符触及力度边界，已限幅。</p>}
    {!!data.muted && <p>含 {data.muted} 个已静音的音符：同步处理力度，保留静音标记。</p>}
  </>;
}
