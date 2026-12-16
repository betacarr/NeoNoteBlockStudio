import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { Minus, Plus, ArrowCounterClockwise } from '@phosphor-icons/react';
import { MAX_VELOCITY_ANCHORS, nearestAttack, type VelocityAnchor } from '../core/velocity-contour';
import './VelocityContour.css';

interface Props {
  ticks: readonly number[];
  points: VelocityAnchor[];
  change: (points:VelocityAnchor[])=>void;
  format: (tick:number)=>string;
  status: (reason:string)=>void;
}

interface Gesture {
  id:number; points:VelocityAnchor[]; index:number;
  x:number; y:number; moved:boolean; origin:VelocityAnchor; onHandle:boolean;
}

const margin=10, width=400, height=156;
const cap=(value:number,a:number,b:number)=>Math.max(a,Math.min(b,value));
const at=(points:VelocityAnchor[],i:number,delta:Partial<VelocityAnchor>)=>
  points.map((p,j)=>j===i ? {...p,...delta} : p);
const percent=(value:number)=>Math.round(1000*value)/10;

/** Only the small set of anchors is redrawn during a drag. Commit it to
 * the *preview* on release, then the parent computes all note deltas once. */
export function VelocityContour({ticks,points,change,format,status}: Props) {
  const [picked,pick]=useState(0);
  const [notice,setNotice]=useState('');
  const [draft,setDraft]=useState<{field:'x'|'y';text:string}>();
  const [drag,setDrag]=useState<{points:VelocityAnchor[];index:number}>();
  const gesture=useRef<Gesture | undefined>(undefined);
  const start=ticks[0],span=ticks[ticks.length-1]-start;
  const x=(tick:number)=>margin+width*(tick-start)/span;
  const y=(delta:number)=>margin+height*(1-delta)/2;
  const max=Math.min(MAX_VELOCITY_ANCHORS,ticks.length);
  const marks=useMemo(()=>{
    const lines=new Set<number>();
    for (const tick of ticks) lines.add(Math.round(margin+width*(tick-start)/span));
    return [...lines].map(a=>'M'+a+' '+(margin+height-4)+'v4').join('');
  },[ticks,start,span]);
  const shown=drag?.points ?? points, index=drag?.index ?? picked, current=shown[index];
  const bound=(list:VelocityAnchor[],i:number):[number,number]=>{
    if (i===0) return [0,0];
    if (i===list.length-1) return [ticks.length-1,ticks.length-1];
    return [nearestAttack(ticks,list[i-1].tick)+1,nearestAttack(ticks,list[i+1].tick)-1];
  };
  const [minIndex,maxIndex]=bound(shown,index), position=nearestAttack(ticks,current.tick);
  const update=(list:VelocityAnchor[],i:number)=>{
    setNotice('');setDraft(undefined);status('');pick(i);change(list);
  };
  const insert=()=>{
    if (points.length>=max || gesture.current) return;
    const indices=points.map(p=>nearestAttack(ticks,p.tick));
    // Prefer the interval immediately following this point, else the widest
    // remaining gap. This also permits placing points on subpixel attacks.
    let gap=picked;
    if (gap===indices.length-1 || indices[gap+1]-indices[gap]<2) {
      gap=0;
      for (let i=1;i<indices.length-1;i++) {
        if (indices[i+1]-indices[i]>indices[gap+1]-indices[gap]) gap=i;
      }
    }
    const previous=points[gap], next=points[gap+1];
    const tick=ticks[Math.floor((indices[gap]+indices[gap+1])/2)];
    const f=(tick-previous.tick)/(next.tick-previous.tick);
    const delta=Math.round(((1-f)*previous.delta+f*next.delta)*1000)/1000;
    const list=[...points];list.splice(gap+1,0,{tick,delta});
    update(list,gap+1);
  };
  function locate(e: PointerEvent<SVGSVGElement>) {
    const rect=e.currentTarget.getBoundingClientRect();
    const dx=(e.clientX-rect.left)/rect.width*(width+2*margin);
    const dy=(e.clientY-rect.top)/rect.height*(height+2*margin);
    const tick=ticks[nearestAttack(ticks,start+span*cap((dx-margin)/width,0,1))];
    const delta=Math.round(100*cap(1-2*(dy-margin)/height,-1,1))/100;
    return {dx,dy,tick,delta};
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (e.button!==0 || !e.isPrimary || gesture.current) return;
    e.preventDefault();
    const {dx,dy,tick,delta}=locate(e);
    let i=-1, distance=10;
    points.forEach((p,j)=>{
      const d=Math.hypot(dx-x(p.tick),dy-y(p.delta));
      if (d<distance) {i=j;distance=d;}
    });
    const list=[...points], onHandle=i>=0;
    if (i<0) {
      i=list.findIndex(p=>p.tick>=tick);
      if (list[i].tick===tick) list[i]={tick,delta};
      else {
        if (list.length>=max) {setNotice('已达控制点上限，请先移除一个中间点。');return;}
        list.splice(i,0,{tick,delta});
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current={id:e.pointerId,points:list,index:i,x:e.clientX,y:e.clientY,moved:false,origin:list[i],onHandle};
    setDraft(undefined);setDrag({points:list,index:i});status('drag');
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const g=gesture.current;
    if (!g || e.pointerId!==g.id) return;
    if (!g.moved && Math.hypot(e.clientX-g.x,e.clientY-g.y)<2) return;
    const {tick,delta}=locate(e), [lo,hi]=bound(g.points,g.index);
    // A purely horizontal gesture must not round a typed decimal, and a
    // vertical gesture must not jump to an adjacent dense beat.
    const snapped=g.onHandle && Math.abs(e.clientX-g.x)<2 ? g.origin.tick : ticks[cap(nearestAttack(ticks,tick),lo,hi)];
    const value=g.onHandle && Math.abs(e.clientY-g.y)<2 ? g.origin.delta : delta;
    g.moved=true;g.points=at(g.points,g.index,{tick:snapped,delta:value});
    setDrag({points:g.points,index:g.index});
  }
  function finish(e:PointerEvent<SVGSVGElement>, apply:boolean) {
    const g=gesture.current;
    if (!g || e.pointerId!==g.id) return;
    if (apply) move(e);
    gesture.current=undefined; setDrag(undefined);
    if (apply) update(g.points,g.index);
    else status('');
  }
  const edit=(field:'x'|'y',input:HTMLInputElement)=>{
    setDraft({field,text:input.value});
    if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
      status(field==='x' ? '请选择相邻控制点之间的有效起音序号。' : '增减量范围为 −100 到 +100，精确到 0.1 个百分点。');
      return;
    }
    const value=input.valueAsNumber;
    status('');
    change(at(points,index,field==='x' ? {tick:ticks[value-1]} : {delta:value/100}));
  };
  const sign=percent(current.delta)>0?'+':'';
  return <div className="velocity-contour">
    <div className="contour-readout">
      <span>增减量 · 百分点</span>
      <strong>{format(current.tick)} · {current.tick} tick · {sign}{percent(current.delta)}</strong>
    </div>
    <div className="contour-graph">
      <div aria-hidden="true"><span>+100</span><span>0</span><span>−100</span></div>
    <svg role="img" aria-label="拖动力度控制点" viewBox={'0 0 '+(width+20)+' '+(height+20)} preserveAspectRatio="none"
      onPointerDown={down} onPointerMove={move} onPointerUp={e=>finish(e,true)}
      onPointerCancel={e=>finish(e,false)} onLostPointerCapture={e=>finish(e,false)}>
      <path className="contour-guides" d="M10 10H410 M10 49H410 M10 127H410 M10 166H410"/>
      <path className="contour-zero" d="M10 88H410"/>
      <path className="contour-ticks" d={marks}/>
      <path className="contour-fill" d={'M10 88 '+shown.map(p=>'L'+x(p.tick)+' '+y(p.delta)).join(' ')+'L410 88Z'}/>
      <path className="contour-line" d={shown.map((p,j)=>(j?'L':'M')+x(p.tick)+' '+y(p.delta)).join(' ')}/>
      {shown.map((p,i)=><circle key={i} cx={x(p.tick)} cy={y(p.delta)} r={i===index?5.5:4}
        className={i===index?'picked':''}><title>{format(p.tick)} · {percent(p.delta)} 个百分点</title></circle>)}
    </svg>
    </div>
    <div className="contour-fields">
      <select aria-label="选择力度控制点" disabled={!!drag} value={index} onChange={e=>update(points,Number(e.target.value))}>
        {shown.map((p,i)=><option key={i} value={i}>点 {i+1} · {format(p.tick)}</option>)}
      </select>
      <label>起音序号<input type="number" aria-label="控制点起音序号" min={minIndex+1} max={maxIndex+1}
        step={1} required disabled={!!drag || minIndex===maxIndex} value={draft?.field==='x'?draft.text:position+1}
        onChange={e=>edit('x',e.currentTarget)}/></label>
      <label>±<input type="number" aria-label="控制点增减百分点" min={-100} max={100} step={.1} required
        disabled={!!drag} value={draft?.field==='y'?draft.text:percent(current.delta)} onChange={e=>edit('y',e.currentTarget)}/></label>
      <div>
        <button type="button" aria-label="插入控制点" title="插入控制点" disabled={!!drag || points.length>=max} onClick={insert}><Plus size={14}/></button>
        <button type="button" aria-label="移除控制点" title="移除控制点" disabled={!!drag || index===0 || index===points.length-1}
          onClick={()=>update(points.filter((_,i)=>i!==index),index-1)}><Minus size={14}/></button>
        <button type="button" aria-label="重置力度曲线" title="重置力度曲线" disabled={!!drag}
          onClick={()=>update([{tick:start,delta:0},{tick:ticks[ticks.length-1],delta:0}],0)}><ArrowCounterClockwise size={14}/></button>
      </div>
    </div>
    <p>点击加点，拖动对齐起音。首尾时间固定，松手后预览实际力度。</p>
    {notice && <p className="shape-warning">{notice}</p>}
  </div>;
}
