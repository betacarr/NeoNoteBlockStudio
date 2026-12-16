import { useId, useLayoutEffect, useRef, useState } from 'react';
import { searchMenuCommands, type CommandMatch, type EditorDestination } from '../core/command-search';
import { commandAdvice } from '../core/command-advice';
import { Modal } from './Modal';
import type { StudioMenu } from './MenuBar';

export function CommandPalette({
  menus,
  initialQuery='',
  recording,
  run,
  close,
}: {
  menus: StudioMenu[];
  initialQuery?:string;
  recording?:boolean;
  run: (command: string, destination?:EditorDestination) => void;
  close: () => void;
}) {
  const [search,setSearch]=useState(initialQuery);
  const input=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{if(initialQuery)input.current?.select();},[initialQuery]);
  const [chosen,setChosen]=useState<string>();
  const list=useRef<HTMLDivElement>(null);
  const prefix=useId();
  const results=searchMenuCommands(menus,search);
  // An ambiguous deletion must name a target. A quick Enter on “删除”
  // must not choose between a track and its notes/regions.
  const ambiguousDelete=results.length>1 && ['delete','delete-track'].includes(results[0].command);
  const active=chosen ? results.findIndex(row=>row.id===chosen) :
    search.trim() && results.length && !ambiguousDelete ? 0 : -1;
  const current=results[active];
  const id=(i:number)=>prefix+'-choice-'+i;
  useLayoutEffect(()=>{
    const el=list.current;
    if(!el) return;
    if(active<0) el.scrollTop=0;
    else el.children[active]?.scrollIntoView({block:'nearest'});
  },[active,search]);
  const invoke=(row:CommandMatch|undefined)=>{
    // Never skip a disabled match and accidentally execute a different action.
    if (row && !row.disabled) run(row.command,row.destination);
  };
  const hint=!results.length ? '没有匹配项。片段命令请先回到编曲区，或换一个关键词。' :
    ambiguousDelete && !current ? '请选择要删除的对象，或输入完整命令。' :
    current?.disabled && recording ? '请先结束录制，再检查选区与编辑范围。' :
    current?.disabled ? current.hint || '此命令在当前选区或状态下不可用。' :
    commandAdvice(current) ?? '↑ ↓ 选择  ·  Enter 打开  ·  Esc 返回';
  return (
    <Modal title="命令面板" onClose={close}>
      <div className="modal-body command-palette">
        <input
          ref={input} data-autofocus role="combobox" aria-expanded="true" aria-autocomplete="list"
          aria-controls={prefix} aria-activedescendant={current?id(active):undefined}
          aria-label="搜索命令" aria-describedby={prefix+'-hint'}
          placeholder="搜索命令，例如：连奏、最高音、同通道消息"
          maxLength={120} value={search}
          onChange={e=>{setSearch(e.target.value);setChosen(undefined);}}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 ||
              e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
            if(e.key==='Enter') {
              e.preventDefault();e.stopPropagation();
              if(!e.repeat) invoke(current);
              return;
            }
            if(!['ArrowUp','ArrowDown','PageUp','PageDown'].includes(e.key)) return;
            e.preventDefault();e.stopPropagation();
            if (!results.length) return;
            const el=list.current;
            const page=Math.max(1,Math.floor((el?.clientHeight??0)/(el?.firstElementChild?.clientHeight||27)));
            const n=results.length;
            const next=e.key==='ArrowDown' ? (active+1)%n :
              e.key==='ArrowUp' ? (active<0?n-1:(active+n-1)%n) :
              e.key==='PageDown' ? Math.min(n-1,active+page) : Math.max(0,active-page);
            setChosen(results[next].id);
          }}
        />
        <div ref={list} id={prefix} role="listbox" aria-label="命令结果" className="command-palette-results">
          {results.map((row,i)=>{
            const label=row.group===row.label ? row.label : row.group+' · '+row.label;
            return <button type="button" key={row.id} id={id(i)} role="option" tabIndex={-1}
              aria-selected={active===i} disabled={row.disabled} title={row.hint || label}
              onMouseDown={e=>e.preventDefault()} onClick={()=>invoke(row)}>
              <span>{label}</span>
              {row.shortcut && <kbd>{row.shortcut}</kbd>}
            </button>;
          })}
        </div>
        <div id={prefix+'-hint'} role="status" className="command-palette-hint">{hint}</div>
      </div>
    </Modal>
  );
}
