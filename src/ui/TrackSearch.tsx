import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { indexTracks, searchTracks, trackResultWindow, TRACK_HIT_HEIGHT, type TrackHit } from '../core/track-search';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './TrackSearch.css';

interface Props {
  project:Project; filter:string; selected:string; close:()=>void;
  choose:(project:Project, filter:string, id:string)=>void;
}
export function TrackSearch({project,filter,selected,close,choose}:Props) {
  const [source]=useState(()=>({project,filter,index:indexTracks(project,filter)}));
  const stale=source.project!==project || source.filter!==filter;
  const [term,setTerm]=useState('');
  const [cursor,setCursor]=useState(()=>Math.max(0,source.index.findIndex(row=>row.id===selected)));
  const [top,setTop]=useState(0);
  const [error,setError]=useState('');
  const rows=useMemo(()=>searchTracks(source.index,term),[source,term]);
  const list=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
  const prefix=useId(), id=(i:number)=>prefix+'-track-'+i;
  const active=rows[cursor];
  const line=TRACK_HIT_HEIGHT, height=line*7;
  const shown=trackResultWindow(rows.length,top,height,cursor);
  useLayoutEffect(()=>{
    const el=list.current;
    if(!el) return;
    const y=cursor*line;
    if (!rows.length || y<el.scrollTop) el.scrollTop=y;
    else if(y+line>el.scrollTop+el.clientHeight) el.scrollTop=y+line-el.clientHeight;
    setTop(el.scrollTop);
  },[line,rows,cursor]);
  const search=(s:string)=>{setTerm(s);setCursor(0);setError('');};
  function confirm(row?:TrackHit) {
    if(stale||!row||row.blocked) return;
    try {choose(source.project,source.filter,row.id);}
    catch(e){setError(e instanceof Error ? e.message : String(e));}
  }
  const status=stale ? '工程或筛选已变化，请重新打开。' : error ||
    (active ? active.blocked || '只选中轨道，不选择片段，也不移动播放头。' : '没有匹配的轨道。');
  return <Modal title="搜索并选择轨道" onClose={close}>
    <div className="modal-body track-search">
      <div className="track-search-query">
        <input data-autofocus ref={input} role="combobox" aria-expanded="true" aria-autocomplete="list"
          aria-controls={prefix} aria-activedescendant={active?id(cursor):undefined} aria-describedby={prefix+'-status'}
          placeholder="轨名、编号（如 #24）、组名或乐器" aria-label="查找轨道" maxLength={120}
          value={term} onChange={e=>search(e.target.value)} onKeyDown={e=>{
            if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey) return;
            if(e.key==='Enter') {e.preventDefault();e.stopPropagation();if(!e.repeat)confirm(active);return;}
            if(!['ArrowUp','ArrowDown','PageUp','PageDown'].includes(e.key)) return;
            e.preventDefault();e.stopPropagation();setError('');
            if(!rows.length)return;
            const page=Math.max(1,Math.floor((list.current?.clientHeight||height)/line));
            const step=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:e.key==='PageUp'?-page:page;
            setCursor(i=>Math.max(0,Math.min(rows.length-1,i+step)));
          }}/>
        <button type="button" aria-label="清除轨道搜索" disabled={!term}
          onClick={()=>{search('');input.current?.focus();}}>清除</button>
      </div>
      <div ref={list} id={prefix} role="listbox" aria-label="轨道搜索结果" className="track-search-results"
        style={{height:Math.max(2*line,Math.min(height,rows.length*line))}} onScroll={e=>setTop(e.currentTarget.scrollTop)}>
        <div style={{position:'relative',height:rows.length*line}}>
          {shown.map(i=>{
            const row=rows[i];
            const detail=[row.group,row.sound,row.muted?'静音':'',row.locked?'锁定':''].filter(Boolean).join(' · ');
            return <button key={row.id} type="button" role="option" id={id(i)} tabIndex={-1}
              aria-selected={cursor===i} aria-disabled={stale||!!row.blocked} aria-setsize={rows.length} aria-posinset={i+1}
              style={{top:i*line,height:line}} title={row.blocked || row.name+' · '+detail}
              onMouseDown={e=>e.preventDefault()} onClick={()=>{setCursor(i);setError('');confirm(row);}}>
              <span className="track-hit-number">{String(row.number).padStart(2,'0')}</span>
              <span className="track-hit-name"><strong>{row.name}</strong><small>{detail}</small></span>
              <span className="track-hit-state">{row.blocked?'已隐藏':row.id===selected?'当前':''}</span>
            </button>;
          })}
        </div>
      </div>
      <p id={prefix+'-status'} role="status">{status}</p>
      <div className="track-search-actions">
        <span>{rows.length} / {source.index.length} 轨</span>
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!active||!!active.blocked||stale} onClick={()=>confirm(active)}>选择轨道</button>
      </div>
    </div>
  </Modal>;
}
