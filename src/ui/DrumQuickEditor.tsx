import { useLayoutEffect, useRef, useState } from 'react';
import { CaretRight, Plus, SpeakerHigh, Trash, X } from '@phosphor-icons/react';
import type { DrumHit, DrumMapping } from '../core/types';
import { drumInstrument, noteName } from '../core/instruments';
import { gmPercussionName } from '../core/gm-percussion';
import { uid } from '../core/project';
import { InstrumentBlock } from './InstrumentBlock';
import { InstrumentLibrary, type InstrumentSource } from './InstrumentLibrary';
import { newDrumHit } from './drum-edit';
import type { DrumRowTarget } from './DrumRowHeaders';

export function DrumQuickEditor({target, original, count, instruments, loaded, message, onClose, audition, finish}: InstrumentSource & {
  target:DrumRowTarget;
  original?:DrumMapping;
  count:number;
  message:string;
  onClose:()=>void;
  audition:(notes:DrumHit[])=>void;
  finish:(mapping:DrumMapping, independent:boolean, detailLayer?:number)=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const {midi} = target;
  const gm = gmPercussionName(midi);
  const [mapping,setMapping] = useState<DrumMapping>(()=>{
    const preferred = drumInstrument(midi);
    const instrument = instruments.find(i=>i.id===preferred) ?? instruments[0];
    return original ?? {id:uid(),trigger:midi,name:gm,notes:[newDrumHit(instrument.id)]};
  });
  const [layer,setLayer] = useState(0);
  const [independent,setIndependent] = useState(count>1);
  const {notes} = mapping, current = notes[layer];
  const label = (id:string)=>instruments.find(i=>i.id===id)?.name;
  useLayoutEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    const place = ()=>{
      el.style.left = Math.max(8, Math.min(target.x,innerWidth-el.offsetWidth-8))+'px';
      el.style.top = Math.max(8, Math.min(target.y-el.offsetHeight/2,innerHeight-el.offsetHeight-8))+'px';
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);window.addEventListener('resize',place);place();
    el.querySelector('input')!.select();
    return ()=>{observer.disconnect();window.removeEventListener('resize',place);el.close();};
  },[target]);
  useLayoutEffect(()=>{
    form.current!.querySelector('.drum-voice[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  },[layer]);
  function patch(index:number, change:Partial<DrumHit>){
    setMapping({...mapping,notes:notes.map((n,i)=>i===index?{...n,...change}:n)});
  }
  function submit(details:boolean) {
    if(!form.current!.reportValidity()) return;
    if(!details && JSON.stringify(original)===JSON.stringify(mapping)){onClose();return;}
    finish(mapping,independent,details ? layer : undefined);
  }
  return <dialog className="drum-quick" ref={dialog} aria-label="快捷编辑鼓组映射"
    onCancel={e=>{e.preventDefault();onClose();}} onKeyDown={e=>e.stopPropagation()}
    onPointerDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <form ref={form} onSubmit={e=>{e.preventDefault();submit(false);}}>
      <div className="drum-quick-line"><strong>{original?'编辑':'新建'}映射 · MIDI {midi}</strong>
        <button type="button" aria-label="关闭快捷编辑" onClick={onClose}><X size={16}/></button></div>
      <div className="drum-quick-ref">触发键 {noteName(midi)}　/　{gm?'GM 参考 · '+gm:'自定义触发'}</div>
      <label>映射名称<input aria-label="映射名称" value={mapping.name??''} maxLength={200} placeholder={gm??'未命名映射'}
        onChange={e=>setMapping({...mapping,name:e.target.value})}/></label>
      <div className="drum-quick-line"><b>实际子音符</b>
        <button type="button" disabled={notes.length>=256} onClick={()=>{
          setMapping({...mapping,notes:[...notes,newDrumHit(current.instrumentId)]});setLayer(notes.length);
        }}><Plus size={14}/> 添加</button></div>
      <div className="drum-quick-row drum-quick-ref"><span>音色</span><span>输出 MIDI</span><span>音名</span></div>
      <div className="drum-quick-hits">{notes.map((note,i)=>
        <div key={note.id} className="drum-quick-row">
          <button type="button" className="drum-voice" aria-pressed={i===layer} onClick={()=>setLayer(i)}>
            <InstrumentBlock instrumentId={note.instrumentId} size={24} decorative/>
            <span>{label(note.instrumentId)}</span><CaretRight size={14}/></button>
          <input aria-label={`子音符 ${i+1} 输出 MIDI`} type="number" min={0} max={127} required
            defaultValue={note.midi} onFocus={()=>setLayer(i)}
            onChange={e=>{if(e.currentTarget.validity.valid)patch(i,{midi:e.currentTarget.valueAsNumber});}}/>
          <span>{noteName(note.midi)}</span>
          <button type="button" aria-label={`删除子音符 ${i+1}`} disabled={notes.length===1} onClick={()=>{
            setMapping({...mapping,notes:notes.filter(n=>n.id!==note.id)});
            setLayer(Math.min(layer-Number(i<layer),notes.length-2));
          }}><Trash size={15}/></button>
        </div>)}</div>
      {count>1 && <label>应用范围<select value={independent?'local':'all'} onChange={e=>setIndependent(e.target.value==='local')}>
        <option value="local">仅当前轨道（复制为独立预设）</option><option value="all">更新共享预设（影响 {count} 条轨道）</option>
      </select></label>}
      {message && <div role="alert">{message}</div>}
      <div className="drum-quick-actions">
        <button type="button" onClick={()=>{if(form.current!.reportValidity())audition(notes);}}><SpeakerHigh size={16}/>试听整组</button>
        <button type="button" onClick={()=>submit(true)}>详细编辑</button>
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="primary">应用</button>
      </div>
    </form>
    <aside className="drum-library" aria-label="子音符音色库">
      <div className="drum-quick-line"><b>音色库</b><span>子音符 {layer+1} · {label(current.instrumentId)}</span></div>
      <InstrumentLibrary key={current.id} instruments={instruments} loaded={loaded} revealCurrent value={current.instrumentId}
        onPick={instrumentId=>{
          if(!form.current!.reportValidity())return;
          patch(layer,{instrumentId});audition([{...current,instrumentId,offsetBeats:0}]);
        }}/>
      <div className="drum-quick-ref"><SpeakerHigh size={15}/> 单击选用并试听</div>
    </aside>
  </dialog>;
}
