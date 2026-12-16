import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { fishboneRows, previewFishbone, referenceFishbone } from '../core/fishbone-preview';
import type { FishbonePreview, FishboneRow, FishboneSelection } from '../core/fishbone-preview';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './FishbonePreviewDialog.css';

const percent=(value:number)=>value>0&&value<.0001?'<0.01%':Number((value*100).toFixed(2))+'%';
const time=(ms:number)=>String(Number(ms.toFixed(6)));
const voices={D:'干声',L:'左湿',R:'右湿',C:'居中'};
const label=(r:FishboneRow)=>voices[r.side]+(r.tap?' '+r.tap:'');
const offset=(ms:number)=>(ms>0?'+':'')+time(ms)+' ms';
const levels=(r:FishboneRow)=>percent(r.target)+' → '+(r.estimate===undefined?'未布线':percent(r.estimate));

/** Plan view. The x-axis is the spine take-off, not the note onset. One
 * vertical rib is one physical branch. Centered misses never get a fake lane. */
function Spines({rows,active,pick,complete}:{rows:FishboneRow[];active:FishboneRow;pick:(row:FishboneRow)=>void;complete:boolean}){
  const branchRows=rows.filter(r=>r.branch);
  const ticks=Math.max(4,...rows.map(r=>r.hit?.spineRT??r.branch?.spineRT??0));
  const stride=Math.max(2,2*Math.ceil(ticks/12)), start=49, end=464;
  const x=(rt:number)=>start+(end-start)*rt/ticks, y={D:111,L:93,R:129};
  const scale=68/Math.max(15,...branchRows.map(r=>r.branch!.branchLength));
  const timeGrid=Array.from({length:Math.floor(ticks/stride)+1},(_,i)=>stride*i);
  return <svg className="fb-spines" viewBox="0 0 490 258" role="img" aria-label="俯视图：干声独立，左湿向上，右湿向下；横轴是主脊出线时刻">
    {timeGrid.map(t=><g key={t}>
      <line x1={x(t)} x2={x(t)} y1="12" y2="215" className="fb-grid"/>
      <text x={x(t)} y="232" textAnchor="middle">{t}</text>
    </g>)}
    <text x="10" y="232">RT</text>
    <text x="247" y="250" textAnchor="middle">主脊出线时刻 · 1 RT = 100 ms</text>
    {(['L','D','R'] as const).map(side=>{
      const lane=rows.filter(r=>r.side===side&&(r.hit||r.branch));
      const last=Math.max(0,...lane.map(r=>r.hit?.spineRT??r.branch!.spineRT));
      return <g data-spine={side} className={'fb-'+side} key={side}>
        <text x="10" y={y[side]+3} className="fb-label">{voices[side]}</text>
        <path d={'M40 '+y[side]+' H476'} className="fb-rail"/>
        {lane.length>0 && <path d={'M40 '+y[side]+' H'+x(last)} className="fb-wire"/>}
      </g>;
    })}
    {rows.map(r=>{
      if(r.side==='C'||!r.hit&&!r.branch) return null;
      const b=r.branch,px=x(r.hit?.spineRT??b!.spineRT),py=y[r.side],sign=r.side==='L'?-1:1;
      const endY=py+sign*(b?.branchLength??0)*scale;
      return <g key={r.key} data-key={r.key} className={'fb-mark fb-'+r.side} opacity={r.source===active.source?1:.62}
        onClick={()=>pick(r)} data-endpoint={r.hit?.position.join(',')} data-rt={r.hit?.rt} data-spine-rt={r.hit?.spineRT??b?.spineRT}>
        <title>{label(r)+' · '+time(r.onsetMs)+' ms · '+levels(r)}</title>
        <line x1={px} x2={px} y1={py} y2={endY} stroke="transparent" strokeWidth={12}/>
        <line x1={px} x2={px} y1={py} y2={endY} className="fb-wire"/>
        {b?.occupancy.filter(cell=>cell.role==='extension-repeater'||cell.role==='phase-repeater').map(cell=>
          <rect key={cell.step} x={px-2.5} y={py+sign*cell.step*scale-2.5} width="5" height="5"
            className={cell.role==='extension-repeater'?'fb-boost':'fb-phase'}/>)}
        {active===r&&<circle cx={px} cy={endY} r={9} fill="none" stroke="currentColor" strokeWidth="1.5"/>}
        <circle cx={px} cy={endY} r={active===r?5:4} className="fb-end" fill="currentColor"/>
      </g>;
    })}
    {!complete&&<text x="10" y="14" className="fb-incomplete">候选</text>}
  </svg>;
}

function Detail({row,valid}:{row:FishboneRow;valid:boolean}){
  const b=row.branch, h=row.hit;
  const main=h?.spineRT??b?.spineRT, phase=h?.phaseRT??b?.phaseRT, boost=h?.renewals??b?.extensionRT;
  return <div className="fb-detail" role="status" data-testid="fishbone-inspection">
    <strong>{label(row)} · {time(row.onsetMs)} ms</strong>
    <span>{levels(row)}{row.estimate!==undefined?' · '+(row.estimate>row.target?'+':'')+Number(((row.estimate-row.target)*100).toFixed(2))+' 百分点':''}</span>
    {main!==undefined&&<span>{valid?'触发':'候选刻'} {h?.rt??b?.rt} RT = 主脊 {main} + 相位 {phase} + 续接 {boost}
      {b?' · 支路 '+b.branchLength+' 格':''}{row.drift?' · 差 '+offset(row.drift):''}</span>}
    {h&&<span>投影坐标 ({h.position.join(', ')}) · {h.instrument} / {h.pitch} · 按下后 {h.buttonGT} 游戏刻</span>}
    {row.problem&&<span className="fb-issue">{row.problem}</span>}
  </div>;
}

function Inspection({view,demo}:{view:FishbonePreview;demo:boolean}){
  const rows=useMemo(()=>fishboneRows(view),[view]);
  const [selected,setSelected]=useState('');
  const list=useRef<HTMLDivElement>(null),id=useId();
  const active=rows.find(r=>r.key===selected)??rows.find(r=>r.problem)??rows.find(r=>r.branch?.extensionRT)??rows[0];
  const index=rows.indexOf(active), out=view.geometry?.output;
  const pick=(r:FishboneRow)=>{setSelected(r.key);list.current?.focus({preventScroll:true});};
  useLayoutEffect(()=>{
    const box=list.current,node=box?.children[index] as HTMLElement|undefined;
    if(!box||!node) return;
    if(node.offsetTop<box.scrollTop) box.scrollTop=node.offsetTop;
    else if(node.offsetTop+node.offsetHeight>box.scrollTop+box.clientHeight)
      box.scrollTop=node.offsetTop+node.offsetHeight-box.clientHeight;
  },[index,view]);
  const navigate=(e:KeyboardEvent)=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey) return;
    const move:Record<string,number>={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:rows.length-1,PageUp:index-6,PageDown:index+6};
    if(!Object.hasOwn(move,e.key))return;
    e.preventDefault();e.stopPropagation();pick(rows[Math.min(rows.length-1,Math.max(0,move[e.key]))]);
  };
  if(!active) return <div className="fb-empty">
    <h3>当前音符无法排布</h3>
    <p>{view.issue}</p>
    <p>可试用竖琴原音、独立左右、300 ms 间隔，或切换到「验证短谱」。</p>
  </div>;
  return <>
    <div className={'fb-state'+(out?'':' fb-issue')} role="status" data-layout={out?'complete':'rejected'}>
      {out?<><b>{demo?'已验证短谱':'单音可排布'}</b><span>{out.hits.length} 声 · {out.cells.length} 个方块 · {rows.filter(r=>r.hit?.renewals).length} 条支路需续接</span></>
        :<><b>不能完整放置</b><span>{view.issue}</span></>}
    </div>
    <div className="fb-columns">
      <div className="fb-map">
        <Spines rows={rows} active={active} pick={pick} complete={!!out}/>
        <div className="fb-legend"><span>● 音符盒</span><span>□ 相位</span><span>■ 续接</span>
          <span>支路越长，预计越轻</span></div>
        <Detail row={active} valid={!!out}/>
      </div>
      <div className="fb-steps">
        <div className="fb-head"><span>起音 / ms</span><span>声部</span><span>目标 → {out?'估算':'候选'}</span></div>
        <div className="fb-list" role="listbox" aria-label="逐声布局与衰减" ref={list} tabIndex={0}
          aria-activedescendant={id+'-'+index} onKeyDown={navigate}>
          {rows.map((r,i)=><div key={r.key} role="option" id={id+'-'+i} aria-selected={r===active}
            data-index={i} data-tap={r.tap} data-side={r.side} data-target={r.target} data-estimate={r.estimate}
            data-time={r.onsetMs} data-error={!!r.problem} onClick={()=>pick(r)} title={r.problem??'上条是目标力度，下条是距离估算。点选查看支路时序。'}>
            <span>{time(r.onsetMs)}</span><strong className={'fb-'+r.side}>{label(r)}</strong>
            <span>{levels(r)}{r.problem?' !':''}
              <svg className={'fb-level fb-'+r.side} viewBox="0 0 100 6" aria-hidden="true" preserveAspectRatio="none">
                <rect width="100" height="6" fill="currentColor" opacity=".08"/>
                <rect width={100*r.target} height="2" fill="currentColor" opacity=".68"/>
                {r.estimate!==undefined&&<rect y="4" width={100*r.estimate} height="2" fill="currentColor"/>}
              </svg>
            </span>
          </div>)}
        </div>
        <div className="fb-foot">{out?'上条是目标，下条是距离估算。':'仅供排查，没有输出部分投影。'} ↑ ↓ 查看各声</div>
      </div>
    </div>
  </>;
}

export function FishbonePreviewDialog({project,selection:s,onClose}:{
  project:Project; selection:FishboneSelection; onClose:()=>void;
}){
  const [demo,setDemo]=useState(false), [directionOnly,setDirectionOnly]=useState(false);
  const {track,region,firstNote,multi,selectedNotes}=s;
  const view=useMemo(()=>demo?referenceFishbone():previewFishbone(project,
    {track,region,firstNote,multi,selectedNotes},directionOnly),
    [demo,project,track,region,firstNote,multi,selectedNotes,directionOnly]);
  return <Modal title="鱼骨布局预览" wide onClose={onClose}>
    <div className="modal-body fb-preview" data-testid="fishbone-preview" data-mode={demo?'reference':'current'}>
      <div className="fb-title">
        <div><strong title={view.label}>{view.label}</strong>
          <span>{demo?'独立范例 · Java 1.19.4 游戏测试通过':'只读 · 以一个原音为时间零点'}
            {view.tick!==undefined?' · 工程 tick '+time(view.tick):''}</span>
        </div>
        <div className="fb-tabs">
          <button type="button" aria-pressed={!demo} onClick={()=>setDemo(false)}>当前轨</button>
          <button type="button" aria-pressed={demo} onClick={()=>setDemo(true)}>验证短谱</button>
        </div>
      </div>
      {view.note&&<div className="fb-config">
        <span>干声 Y +{view.note.dryY-82} 格{view.autoHeight?'（按力度估算）':''}</span>
        <span>独立湿声 · 摆幅 {percent(view.panAmount??0)}</span>
        {view.note.dryPan!==0&&<label><input type="checkbox" checked={directionOnly}
          onChange={e=>setDirectionOnly(e.currentTarget.checked)}/>干声只按方向{view.note.dryPan<0?'左':'右'}偏一格</label>}
      </div>}
      <Inspection key={demo?'reference':'current'} view={view} demo={demo}/>
      <p className="fb-note">Java 1.19.4 · 模型假定听者沿主轴跟随，朝东；力度由距离估算，并非实测响度。湿声只还原左右方向，不等同于连续声像。<br/>
        红石入口另有 2 游戏刻延迟。这里只检查布局，不改播放、导出或工程。</p>
    </div>
  </Modal>;
}
