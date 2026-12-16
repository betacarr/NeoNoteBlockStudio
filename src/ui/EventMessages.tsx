import { useId,useLayoutEffect,useMemo,useRef,useState } from 'react';
import { MIDI_MESSAGE_KINDS, type MessageKind } from '../core/attack-messages';
import { inspectEventMessages,filterMessages,type EventMessageReport } from '../core/event-messages';
import type { NoteScopeSource } from '../core/note-filter';
import { EVENT_HEIGHT,visibleEvents } from '../core/note-events';
import './EventMessages.css';

interface Props {
  source:NoteScopeSource;ids:ReadonlySet<string>;limit?:number;back:()=>void;
}
export function EventMessages({source,ids,limit,back}:Props) {
  const [load]=useState(()=>{
    try {return {report:inspectEventMessages(source,ids,limit)};}
    catch (e) {return {error:e instanceof Error ? e.message : String(e)};}
  });
  const label=limit===undefined?'返回事件表':'返回时间微调';
  return <div className="modal-body note-events event-messages">
    <h3>同通道消息 <span>只读</span></h3>
    {load.report ? <Report report={load.report} blockedOnly={limit!==undefined} label={label} back={back}/> :
      <><p role="alert">{load.error}</p><button onClick={back}>{label}</button></>}
  </div>;
}

function Report({report,blockedOnly,label,back}:{report:EventMessageReport;blockedOnly:boolean;label:string;back:()=>void}) {
  const [kind,setKind]=useState<MessageKind|'all'>('all');
  const [channel,setChannel]=useState<number|'all'>('all');
  const [blocked,setBlocked]=useState(blockedOnly);
  const rows=useMemo(()=>filterMessages(report,kind,channel,blocked),[report,kind,channel,blocked]);
  const prefix=useId(),list=useRef<HTMLDivElement>(null);
  const [active,setActive]=useState(0),[top,setTop]=useState(0);
  const current=rows[active];
  const {first,end}=visibleEvents(rows.length,top,240);
  useLayoutEffect(()=>{list.current?.focus({preventScroll:true});},[]);
  useLayoutEffect(()=>{
    setActive(0);setTop(0);
    if (list.current) list.current.scrollTop=0;
  },[rows]);
  useLayoutEffect(()=>{
    const el=list.current;
    if (!el) return;
    const y=active*EVENT_HEIGHT;
    if (el.scrollTop>y) el.scrollTop=y;
    else if (el.scrollTop+el.clientHeight<y+EVENT_HEIGHT) el.scrollTop=y+EVENT_HEIGHT-el.clientHeight;
    setTop(el.scrollTop);
  },[active]);
  return <>
    <p className="event-detail">核对起点 tick {report.first} · {report.channels.length} 个输出通道 · {report.rows.length} 条源消息 · {report.blocked} 条需保护</p>
    <div className="event-tools">
      <select aria-label="消息种类" value={kind} onChange={e=>setKind(e.target.value as typeof kind)}>
        <option value="all">所有种类</option>
        {[...report.kinds].map(k=><option key={k} value={k}>{MIDI_MESSAGE_KINDS[k]}</option>)}
      </select>
      <select aria-label="输出通道" value={channel} onChange={e=>setChannel(e.target.value==='all'?'all':Number(e.target.value))}>
        <option value="all">全部通道</option>
        {report.channels.map(c=><option key={c} value={c}>通道 {c+1}</option>)}
        {report.kinds.has('route') && <option value="-1">系统或端口</option>}
      </select>
      <label><input type="checkbox" checked={blocked} onChange={e=>setBlocked(e.target.checked)}/> 只看需保护消息</label>
    </div>
    <div className="event-grid">
      <div aria-hidden="true" className="event-cols event-heading">
        <span>工程 tick</span><span>通道</span><span>来源</span><span>消息 · 原始值</span><span>源 tick</span><span>时移检查</span>
      </div>
      <div ref={list} className="event-window" role="listbox" aria-label="已保存的 MIDI 消息" tabIndex={0}
        style={{maxHeight:Math.max(3,Math.min(8,report.rows.length))*EVENT_HEIGHT}}
        aria-activedescendant={current && active>=first && active<end ? prefix+'-'+active : undefined}
        onScroll={e=>setTop(e.currentTarget.scrollTop)} onKeyDown={e=>{
          const step=Math.max(1,Math.floor(e.currentTarget.clientHeight/EVENT_HEIGHT)-1);
          const at:Record<string,number>={ArrowDown:active+1,ArrowUp:active-1,PageDown:active+step,PageUp:active-step,Home:0,End:rows.length-1};
          if (rows.length && Object.prototype.hasOwnProperty.call(at,e.key)) {
            setActive(Math.max(0,Math.min(rows.length-1,at[e.key])));e.preventDefault();e.stopPropagation();
          }
        }}>
        <div style={{height:rows.length*EVENT_HEIGHT,position:'relative'}}>
          {rows.slice(first,end).map((r,offset)=>{
            const i=first+offset;
            return <div id={prefix+'-'+i} key={i} role="option" aria-selected={i===active} aria-posinset={i+1} aria-setsize={rows.length}
              className={'event-cols event-row'+(i===active?' current':'')} style={{top:i*EVENT_HEIGHT,height:EVENT_HEIGHT}}
              onClick={()=>{list.current?.focus();setActive(i);}}>
              <span>{r.tick??'裁剪区外'}</span><span>{r.channel===undefined?'全局':r.channel+1}</span>
              <span title={r.owner}>{r.owner}</span><span title={r.label}>{r.label}</span><span>{r.sourceTick}</span>
              <span className={r.blocked?'needs-guard':''}>{r.blocked?'需保护':'早于起点'}</span>
            </div>;
          })}
        </div>
        {!rows.length && <p className="event-none">{report.rows.length?'没有符合筛选条件的消息。':'没有相关的已存储通道消息。'}</p>}
      </div>
    </div>
    {current && <p className="event-detail">{current.owner} · {current.label} · 源 tick {current.sourceTick} · {
      !current.occurrences ? '裁剪区外，仅作来源保护' : current.occurrences>1 ?
        '首次 tick '+current.tick+' 至末次 '+current.lastTick+'，共 '+current.occurrences+' 次' : '工程 tick '+current.tick
    }</p>}
    <p>同时检查同通道的折叠、锁定和静音轨；循环按源消息列一次。需保护的消息会阻止单独时移或重复。更早的起音会重新核对音色切换。</p>
    {!!report.mapped && <p>这里不展开 {report.mapped} 条鼓组映射轨的子音。同音重叠和跨轨收音在变换时另行核对。</p>}
    <div className="event-actions"><span aria-live="polite">显示 {rows.length} 条{report.cropped?' · 全表含 '+report.cropped+' 条裁剪区外消息':''}</span>
      <button className="primary" onClick={back}>{label}</button>
    </div>
  </>;
}
