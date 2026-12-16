import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { MultiRoll } from '../core/multi-roll';
import { noteScopeSource, type NoteScopeSource } from '../core/note-filter';
import {
  EVENT_HEIGHT, EVENT_SORTS, nearestEvent, noteEventIndex, noteEventRows, selectEventRows, visibleEvents,
  type EventQuery, type EventSelection, type EventSort,
} from '../core/note-events';
import { noteName } from '../core/instruments';
import { createTempoMap } from '../core/time';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import { EventTimingDialog } from './EventTimingDialog';
import { EventMessages } from './EventMessages';
import type { TimeShapePlan } from '../core/note-time-shape';
import './NoteEvents.css';

interface Props {
  project:Project; primaryId:string; ids:ReadonlySet<string>; editable:ReadonlySet<string>; roll?:MultiRoll;
  playhead:number; close:()=>void;
  locate:(source:NoteScopeSource, ids:ReadonlySet<string>)=>void;
  retime:(source:NoteScopeSource,plan:TimeShapePlan,accepted:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function NoteEvents(props:Props) {
  const [snapshot]=useState(()=>{
    try { return {source:noteScopeSource(props.project,props.primaryId,props.ids,props.editable,props.roll,true),editable:props.editable}; }
    catch (error) { return {error:message(error)}; }
  });
  const s=snapshot.source;
  const current=s && s.project===props.project && s.input===props.ids && s.roll===props.roll &&
    s.primary.id===props.primaryId && props.editable===snapshot.editable;
  return <Modal title="音符事件表" wide onClose={props.close}>
    {current ? <Table source={s} close={props.close} locate={props.locate} playhead={props.playhead} editable={props.editable} retime={props.retime}/> :
      <div className="modal-body"><p role="alert">{snapshot.error || '工程或卷帘选区已变化，请重新打开。'}</p>
        <button onClick={props.close}>关闭</button></div>}
  </Modal>;
}

function Table({source:s,close,locate,playhead,editable,retime}:Pick<Props,'close'|'locate'|'playhead'|'editable'|'retime'> & {source:NoteScopeSource}) {
  const index=useMemo(()=>noteEventIndex(s),[s]);
  const tempo=useMemo(()=>createTempoMap(s.project),[s.project]);
  const [{query,rows},setView]=useState(()=>{
    const query:EventQuery={scope:'roll',sort:'time',search:''};
    return {query,rows:noteEventRows(index,query)};
  });
  const prefix=useId(), table=useRef<HTMLDivElement>(null);
  const [top,setTop]=useState(0);
  const [error,setError]=useState('');
  const [panel,setPanel]=useState<'table'|'timing'|'messages'>('table');
  const returnToTable=useRef(false);
  const [selection,setSelection]=useState<EventSelection>(()=>{
    const ids=new Set(s.selected.map(x=>x.note.id));
    const i=ids.size?rows.findIndex(x=>ids.has(x.note.id)):0;
    return {ids,active:i,anchor:i};
  });
  const {active,ids}=selection;
  const current=rows[active];
  const {first,end}=visibleEvents(rows.length,top,270);
  const skipped=s.skipped;
  const reduced=skipped.protected+skipped.shared+skipped.cropped;
  function reveal(i:number) {
    const el=table.current;
    if (!el) return;
    const y=i*EVENT_HEIGHT;
    if (el.scrollTop>y) el.scrollTop=y;
    else if (el.scrollTop+el.clientHeight<y+EVENT_HEIGHT) el.scrollTop=y+EVENT_HEIGHT-el.clientHeight;
    setTop(el.scrollTop);
  }
  useLayoutEffect(()=>{
    if (panel!=='table') return;
    if (returnToTable.current) {table.current?.focus({preventScroll:true});returnToTable.current=false;}
    reveal(selection.active);
  },[selection,rows,panel]);
  function select(i:number,range=false,toggle=false) {
    setError(''); setSelection(prev=>selectEventRows(rows,prev,i,range,toggle));
  }
  function changeFilter(value:Partial<Pick<EventQuery,'scope'|'search'>>) {
    const next={...query,...value}; setError('');
    setView({query:next,rows:noteEventRows(index,next)}); setSelection({active:0,anchor:0,ids:new Set()});
  }
  function sort(sort:EventSort) {
    const next={...query,sort}, sorted=noteEventRows(index,next);
    const i=current ? sorted.indexOf(current) : 0;
    setView({query:next,rows:sorted}); setSelection({ids,active:i,anchor:i});
  }
  function apply(next=ids) {
    if (!next.size) return;
    try { locate(s,next); } catch (e) { setError(message(e)); }
  }
  function all() {
    if (!rows.length) return;
    setSelection({active,anchor:active,ids:new Set(rows.map(x=>x.note.id))});
  }
  function key(e:KeyboardEvent<HTMLDivElement>) {
    if (!rows.length || e.nativeEvent.isComposing) return;
    const step=Math.max(1,Math.floor(e.currentTarget.clientHeight/EVENT_HEIGHT)-1);
    const mod=e.ctrlKey || e.metaKey;
    const at:Record<string,number>={ArrowDown:active+1,ArrowUp:active-1,PageDown:active+step,PageUp:active-step,Home:0,End:rows.length-1};
    if (mod && e.key.toLowerCase()==='a') all();
    else if (e.key==='Enter') apply(ids.size ? ids : new Set([current.note.id]));
    else if (e.key===' ') select(active,e.shiftKey,true);
    else if (Object.prototype.hasOwnProperty.call(at,e.key)) {
      const i=Math.max(0,Math.min(rows.length-1,at[e.key]));
      if (mod && !e.shiftKey) setSelection({...selection,active:i});
      else select(i,e.shiftKey,mod);
    } else return;
    e.preventDefault();e.stopPropagation();
  }
  const back=()=>{returnToTable.current=true;setPanel('table');};
  if (panel==='messages') return <EventMessages source={s} ids={ids} back={back}/>;
  if (panel==='timing') return <EventTimingDialog source={s} ids={ids} editable={editable} retime={retime} back={back}/>;
  return <div className="modal-body note-events">
    <div className="event-tools">
      <select aria-label="事件范围" value={query.scope} onChange={e=>changeFilter({scope:e.target.value as EventQuery['scope']})}>
        <option value="roll">整个卷帘</option><option value="primary">当前片段</option>
        <option value="selection" disabled={!s.selected.length}>原选区</option>
      </select>
      <input type="search" aria-label="搜索音符事件" placeholder="轨名、片段、C4、MIDI 60 或 @960" value={query.search} maxLength={100}
        onChange={e=>changeFilter({search:e.target.value})}
        onKeyDown={e=>{if (e.key==='Enter' && !e.nativeEvent.isComposing && rows.length) {
          e.preventDefault(); select(0);table.current?.focus();
        }}}/>
      <select aria-label="事件排序" value={query.sort} onChange={e=>sort(e.target.value as EventSort)}>
        {Object.entries(EVENT_SORTS).map(([value,title])=><option key={value} value={value}>{title}</option>)}
      </select>
      <button disabled={!rows.length} onClick={()=>{select(nearestEvent(rows,playhead));table.current?.focus();}}>靠近播放头</button>
    </div>
    <div className="event-grid">
      <div aria-hidden="true" className="event-cols event-heading">
        <span>小节.拍</span><span>起音 · tick</span><span>轨道 / 片段</span><span>音高 · MIDI</span><span>力度</span><span>时值 · tick</span>
      </div>
      <div ref={table} role="listbox" aria-multiselectable="true" tabIndex={0} data-autofocus aria-label="可编辑音符事件"
        aria-activedescendant={current && active>=first && active<end ? prefix+'-'+active : undefined}
        className="event-window" onScroll={e=>setTop(e.currentTarget.scrollTop)} onKeyDown={key}>
        <div style={{height:rows.length*EVENT_HEIGHT,position:'relative'}}>
          {rows.slice(first,end).map(({note,tick,region,track},offset)=>{
            const i=first+offset;
            const source=track.name+' / '+index.regions.get(region.id)!.name;
            return <div id={prefix+'-'+i} role="option" aria-posinset={i+1} aria-setsize={rows.length} aria-selected={ids.has(note.id)}
              key={note.id} className={'event-cols event-row'+(i===active?' current':'')} data-tick={tick}
              style={{top:i*EVENT_HEIGHT,height:EVENT_HEIGHT}} onClick={e=>{table.current?.focus();select(i,e.shiftKey,e.metaKey||e.ctrlKey);}}
              onDoubleClick={e=>{if (!e.shiftKey&&!e.ctrlKey&&!e.metaKey) apply(new Set([note.id]));}}>
              <span>{s.meter.format(tick)}</span><span>{tick}</span><span title={source}>{source}</span>
              <span>{noteName(note.midi)} · {note.midi}</span>
              <span>{note.muted?'静 ':''}{Math.round(note.velocity*100)}%</span><span>{note.duration}</span>
            </div>;
          })}
        </div>
        {!rows.length && <p className="event-none">没有匹配的可编辑音符。原选区未改变。</p>}
      </div>
    </div>
    <p className="event-detail">{current ? <>
      {tempo.seconds(current.tick).toFixed(3)} 秒 · 源起音 {current.tick-current.region.start+current.region.offset} tick ·
      {current.track.midiChannel===undefined ? ' 通道自动' : ' 通道 '+(current.track.midiChannel+1)} · 音符声像 {Math.round(current.note.pan*100)}%
      {current.note.muted ? ' · 音符静音' : ''}{current.region.muted?' · 片段静音':''}{current.track.muted?' · 轨道静音':''}
      {current.note.velocity===0?' · 零力度':''}
    </> : '只列可编辑起音，不包含延迟回声或鼓组展开后的事件。'}</p>
    {!!reduced && <p>已略过 {reduced} 个锁定、隐藏、共享、循环或经裁剪的起音。</p>}
    <p>按住 Shift 连选，Ctrl / ⌘ 点选多行。改变范围或搜索会清空表内选择，取消不会改动卷帘。</p>
    {error && <p role="alert">{error}</p>}
    <div className="event-actions">
      <span aria-live="polite">{rows.length} 个事件 · 已选 {ids.size}</span>
      <button disabled={!rows.length || ids.size===rows.length} onClick={all}>全选结果</button>
      <button disabled={!ids.size} onClick={()=>setPanel('messages')}>同通道消息…</button>
      <button disabled={!ids.size} onClick={()=>setPanel('timing')}>时间微调…</button>
      <button onClick={close}>取消</button><button className="primary" disabled={!ids.size} onClick={()=>apply()}>选中并定位</button>
    </div>
  </div>;
}
