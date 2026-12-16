import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { CaretLeft, CaretRight, Play, SpeakerHigh, Stop } from '@phosphor-icons/react';
import { gmPercussionName } from '../core/gm-percussion';
import {
  draftNotes, drumPage, openDrumSource, paintDrumSteps, stepKey, stepNote, stepPreview, stepRates,
  type DrumPage, type DrumSource, type Paint, type StepDraft, type StepRate,
} from '../core/drum-steps';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './DrumStepEditor.css';

interface Props {
  project: Project; regionIds: ReadonlySet<string>; visible: ReadonlySet<string>; playhead: number;
  close: () => void; stop: () => void; listen: (source: Project, preview: Project) => Promise<void>;
  apply: (source: DrumSource, changes: StepDraft) => void;
}
type Stroke = {
  pointer: number; row: number; first: number; action: Paint; startY: number; amount: number;
  last: number; page: DrumPage; base: StepDraft;
};
const empty: StepDraft = new Map();
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const rateLabel = (value: StepRate) => value === 12 ? '1/8 三连音' : value === 24 ? '1/16 三连音' : '1/' + value;

export function DrumStepEditor(props: Props) {
  const [load] = useState(() => {
    try { return { source:openDrumSource(props.project, props.regionIds, props.visible) }; }
    catch (error) { return { error:errorMessage(error) }; }
  });
  const s = load.source;
  const stale = s && (s.project !== props.project || !props.visible.has(s.track.id) ||
    props.regionIds.size !== 1 || !props.regionIds.has(s.region.id));
  const stop = useRef(props.stop); stop.current = props.stop;
  useEffect(() => () => stop.current(), []);
  return <Modal title="鼓组步进" wide onClose={props.close}>
    {s && !stale ? <Grid {...props} source={s}/> : <div className="modal-body">
      <p role="alert">{load.error || '当前片段已变化，请重新选择后打开。'}</p>
      <div className="button-row end"><button onClick={props.close}>关闭</button></div>
    </div>}
  </Modal>;
}

function Grid({source:s,playhead,apply,close,listen,stop}: Props & { source:DrumSource }) {
  const [rate,setRate] = useState<StepRate>(() => s.project.ppq < 4 ? 8 : 16);
  const [anchor,setAnchor] = useState(() => playhead >= s.region.start && playhead < s.lastTick ? playhead : s.region.start);
  const [row,setRow] = useState(s.rows[0].trigger), [point,setPoint] = useState(0);
  const [velocityMode,setVelocityMode] = useState(false);
  const [history,setHistory] = useState<{ stack:StepDraft[]; at:number }>({stack:[empty],at:0});
  const [ink,setInk] = useState<StepDraft>(), stroke = useRef<Stroke | undefined>(undefined);
  const [error,setError] = useState(''), [status,setStatus] = useState('');
  const grid = useRef<HTMLDivElement>(null), request = useRef(0);
  const page = useMemo(() => {
    try { return { value:drumPage(s,anchor,rate) }; }
    catch (error) { return { error:errorMessage(error) }; }
  },[s,anchor,rate]);
  const view = page.value;
  const base = history.stack[history.at], draft = ink ?? base;
  const stats = useMemo(() => {
    if (!view) return { off:0, stacked:0 };
    const ticks = new Set(view.columns.filter(c => c.editable).map(c => c.local));
    const rows = new Set(s.rows.map(r => r.trigger));
    const stacked = new Set<string>(); let off = 0;
    for (const note of draftNotes(s,base)) {
      const at = s.region.start + note.tick - s.region.offset;
      if (at < view.start || at >= view.end) continue;
      const key = stepKey(note.midi,note.tick);
      if (!ticks.has(note.tick) || !rows.has(note.midi)) off++;
      else if (s.unisons.has(key)) stacked.add(key);
    }
    return { off, stacked:stacked.size };
  }, [s,view,base]);
  const editable = (midi:number, index:number) => {
    const col = view?.columns[index];
    return !!col?.editable && !s.unisons.has(stepKey(midi,col.local));
  };
  const focusIndex = editable(row,point) ? point : (view?.columns.findIndex((_,i)=>editable(row,i)) ?? -1);

  function endPreview() { request.current++; stop(); setStatus(''); }
  async function audition(midi?: number) {
    if (!view) return;
    endPreview(); setError('');
    const key = request.current;
    try {
      const preview = stepPreview(s,draft,view,midi);
      await listen(s.project,preview);
      if (key === request.current) setStatus(midi === undefined ? '已试听本页' : '试听 MIDI ' + midi);
    } catch (e) { if (key === request.current) setError(errorMessage(e)); }
  }
  function cancelStroke() { stroke.current = undefined; setInk(undefined); }
  function put(next:StepDraft) {
    cancelStroke(); endPreview(); setError('');
    if (next === base) return;
    const stack = [...history.stack.slice(0,history.at+1),next].slice(-65);
    setHistory({stack,at:stack.length-1});
  }
  function historyStep(direction:number) {
    cancelStroke(); endPreview(); setError('');
    setHistory(h => ({ ...h, at:Math.max(0,Math.min(h.stack.length-1,h.at+direction)) }));
  }
  function changePage(tick:number) {
    cancelStroke(); endPreview(); setAnchor(tick); setError(''); setPoint(0);
  }
  function fill(action:'every'|'alternate'|'four'|'clear') {
    if (!view) return;
    const stride = action === 'alternate' ? 2 : action === 'four' ? 4 : 1;
    const indices = view.columns.flatMap((c,i) => c.editable && c.index % stride === 0 ? [i] : []);
    put(paintDrumSteps(s,base,view,row,indices,action === 'clear' ? 'erase' : 'add'));
  }
  function movePen(e:PointerEvent<HTMLButtonElement>, finish=false) {
    const mark = stroke.current;
    if (!mark || mark.pointer !== e.pointerId) return;
    if (mark.action === 'velocity' && mark.startY === e.clientY) {
      if (finish) cancelStroke(); else setInk(mark.base);
      return;
    }
    const amount = mark.action === 'velocity'
      ? Math.min(1,Math.max(.01,Math.round(mark.amount*100+mark.startY-e.clientY)/100)) : mark.amount;
    if (mark.action !== 'velocity') {
      const hit = document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-step-index]');
      if (hit && grid.current?.contains(hit)) mark.last = Number(hit.dataset.stepIndex);
    }
    const indices = mark.page.columns.flatMap((col,i) => col.editable && i>=Math.min(mark.first,mark.last)
      && i<=Math.max(mark.first,mark.last) ? [i] : []);
    const next = paintDrumSteps(s,mark.base,mark.page,mark.row,indices,mark.action,amount);
    if (finish) put(next); else setInk(next);
  }
  function beginPen(e:PointerEvent<HTMLButtonElement>, midi:number, index:number) {
    if (!view || stroke.current || e.button !== 0 || !editable(midi,index)) return;
    const note = stepNote(s,base,midi,view.columns[index].local);
    e.preventDefault(); e.currentTarget.focus({preventScroll:true}); setRow(midi); setPoint(index);
    if (velocityMode && !note) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    stroke.current = { pointer:e.pointerId,row:midi,first:index,last:index,startY:e.clientY,page:view,base,
      amount:velocityMode ? note!.velocity : .8,action:velocityMode ? 'velocity' : e.shiftKey ? 'accent' : note ? 'erase' : 'add' };
    movePen(e);
  }
  function keys(e:KeyboardEvent<HTMLButtonElement>, midi:number, index:number) {
    if (!view) return;
    if (e.key === ' ' || e.key === 'Enter' || velocityMode && (e.key==='+' || e.key==='-')) {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat || !editable(midi,index)) return;
      const note = stepNote(s,base,midi,view.columns[index].local);
      const amount = Math.min(1,Math.max(.01,((note?.velocity ?? .8)*100 + (e.key==='-' ? -5 : 5))/100));
      const action = velocityMode ? 'velocity' : e.shiftKey ? 'accent' : note ? 'erase' : 'add';
      put(paintDrumSteps(s,base,view,midi,[index],action,velocityMode ? amount : .8)); return;
    }
    const h = e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;
    const v = e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0;
    if (!h && !v) return;
    e.preventDefault(); e.stopPropagation();
    let i = index+h, j = s.rows.findIndex(r=>r.trigger===midi)+v;
    for (; j>=0 && j<s.rows.length && i>=0 && i<view.columns.length; j+=v, i+=h) {
      const trigger = s.rows[j].trigger;
      if (editable(trigger,i)) {
        grid.current?.querySelector<HTMLButtonElement>('[data-trigger="'+trigger+'"][data-step-index="'+i+'"]')?.focus();
        return;
      }
    }
  }
  const label = (midi:number) => s.rows.find(r=>r.trigger===midi)?.name || gmPercussionName(midi) || 'MIDI ' + midi;
  const count = view?.columns.length ?? 16;
  const columnStyle = { gridTemplateColumns:'132px repeat(' + count + ', minmax(26px,1fr))' };
  return <div className="modal-body drum-step-editor" onKeyDown={e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='z' && !e.altKey) {
      e.preventDefault();e.stopPropagation();historyStep(e.shiftKey?1:-1);
    }
    if (e.key==='Escape' && stroke.current) { e.preventDefault();e.stopPropagation();cancelStroke(); }
  }}>
    <div className="drum-step-nav">
      <strong title={s.track.name}>{s.track.name}</strong>
      <button disabled={view?.previous===undefined} aria-label="上一页" onClick={()=>view?.previous!==undefined && changePage(view.previous)}><CaretLeft size={14}/></button>
      <span>{view ? '第 '+view.bar+' 小节 · '+view.numerator+'/'+view.denominator : '步长不可用'}</span>
      <button disabled={view?.next===undefined} aria-label="下一页" onClick={()=>view?.next!==undefined && changePage(view.next)}><CaretRight size={14}/></button>
      <select aria-label="步进时值" value={rate} onChange={e=>{changePage(view?.start ?? anchor);setRate(Number(e.target.value) as StepRate);}}>
        {stepRates.map(value=><option key={value} value={value} disabled={s.project.ppq*4<value}>{rateLabel(value)}</option>)}
      </select>
      <div className="drum-step-modes">
        <button aria-pressed={!velocityMode} onClick={()=>setVelocityMode(false)}>开关</button>
        <button aria-pressed={velocityMode} onClick={()=>setVelocityMode(true)}>力度</button>
      </div>
    </div>
    {view ? <>
      <div ref={grid} className="drum-step-grid" role="group" aria-label="鼓组步进网格">
        <div className="drum-step-row drum-step-ruler" style={columnStyle}>
          <span>触发键</span>
          {view.columns.map(c=><span key={c.index} title={s.meter.format(c.tick)} data-beat={c.beat}>{c.index+1}</span>)}
        </div>
        {s.rows.map(mapping=>{
          const midi=mapping.trigger, title=label(midi);
          return <div key={mapping.id} className="drum-step-row" data-active={midi===row} style={columnStyle}>
            <button className="drum-step-name" aria-pressed={midi===row}
              aria-label={'试听 '+title+' · MIDI '+midi} title={'选中并试听 '+title+' · '+mapping.notes.length+' 个实际击打'}
              onClick={()=>{setRow(midi);void audition(midi);}}>
              <small>{midi}</small><span>{title}</span><SpeakerHigh size={13}/>
            </button>
            {view.columns.map((col,i)=>{
              const note=col.editable ? stepNote(s,draft,midi,col.local) : undefined;
              const stacked=col.editable && s.unisons.has(stepKey(midi,col.local));
              const readOnly=!col.editable || stacked;
              const info=!col.editable?'片段范围外':stacked?'重合音符，请在钢琴卷帘中编辑':
                note?'力度 '+Math.round(note.velocity*100)+'%':'空步';
              return <button type="button" className="drum-step-cell" key={col.index} data-trigger={midi}
                data-step-index={i} data-beat={col.beat} data-velocity={note?.velocity} data-stacked={stacked}
                aria-label={title+' · 第 '+(col.index+1)+' 步'} aria-pressed={!!note} title={title+' · '+s.meter.format(col.tick)+' · '+info}
                disabled={readOnly} tabIndex={row===midi && i===focusIndex?0:-1}
                onFocus={()=>{setRow(midi);setPoint(i);}} onKeyDown={e=>keys(e,midi,i)}
                onClick={e=>{if(e.detail===0 && !velocityMode) put(paintDrumSteps(s,base,view,midi,[i],e.shiftKey?'accent':note?'erase':'add'));}}
                onPointerDown={e=>beginPen(e,midi,i)} onPointerMove={e=>movePen(e)} onPointerUp={e=>movePen(e,true)}
                onPointerCancel={cancelStroke} onLostPointerCapture={e=>{if(stroke.current?.pointer===e.pointerId)cancelStroke();}}>
                {note && col.editable && <i style={{height:Math.max(5,note.velocity*100)+'%'}}/>}
                <span>{stacked?'×':note && col.editable?(velocityMode?Math.round(note.velocity*100):note.velocity===1?'›':''):''}</span>
              </button>;
            })}
          </div>;
        })}
      </div>
      <div className="drum-step-tools">
        <span title={label(row)}>{label(row)}</span>
        <button onClick={()=>fill('every')}>填满</button>
        <button onClick={()=>fill('alternate')}>每 2 步</button>
        <button onClick={()=>fill('four')}>每 4 步</button>
        <button onClick={()=>fill('clear')}>清空本行</button>
        <div className="drum-step-spacer"/>
        <button onClick={()=>historyStep(-1)} disabled={!history.at}>撤销</button>
        <button onClick={()=>historyStep(1)} disabled={history.at+1===history.stack.length}>重做</button>
      </div>
      <p className="field-hint">{velocityMode?'上下拖动亮格调力度，或用 + / − 微调。':'点击开关鼓点，横拖连续绘制或擦除，Shift 点按重音。'} 填充和清空只作用于本页当前行。</p>
      {(stats.off>0 || stats.stacked>0) && <p className="field-hint drum-step-preserved">
        {stats.off>0 && '保留 '+stats.off+' 个非网格或未映射音符。'}{stats.stacked>0 && '保留 '+stats.stacked+' 个重合位置（×）。'}
        请在钢琴卷帘中编辑。</p>}
    </> : <p role="alert">{page.error}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="drum-step-bottom">
      <button disabled={!view} onClick={()=>void audition()}><Play size={13} weight="fill"/>试听本页</button>
      <button aria-label="停止试听" onClick={endPreview}><Stop size={13} weight="fill"/></button>
      <span role="status">{status || (draft.size ? draft.size+' 处更改' : '未修改')} </span>
      <div className="drum-step-spacer"/>
      <button onClick={close}>取消</button>
      <button className="primary" disabled={!base.size || !!ink}
        onClick={()=>{try {endPreview(); apply(s,base);} catch(e){setError(errorMessage(e));}}}>应用步进</button>
    </div>
  </div>;
}
