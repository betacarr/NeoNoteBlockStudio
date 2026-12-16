import { useMemo, useState } from 'react';
import { noteName } from '../core/instruments';
import { leastOutsideShifts, openTransposeSource, planRegionTranspose, type RegionTransposePlan, type TransposeNotes } from '../core/region-transpose';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './RegionSourceEditor.css';
import './RegionTransposeEditor.css';

interface Props {
  project:Project; ids:ReadonlySet<string>; filter:string; close:()=>void;
  selection?:TransposeNotes;
  apply:(plan:RegionTransposePlan,accepted:boolean)=>void;
}
const message=(e:unknown)=>e instanceof Error ? e.message : String(e);
const signed=(n:number)=>n>0?'+'+n:String(n);

export function RegionTransposeEditor({project,ids,filter,selection,close,apply}:Props) {
  const [load]=useState(()=>{
    try { return {source:openTransposeSource(project,ids,filter,selection)}; }
    catch(e){ return {error:message(e)}; }
  });
  const s=load.source;
  const [text,setText]=useState('0'), [accepted,setAccepted]=useState(false), [error,setError]=useState('');
  const stale=s && (s.project!==project || s.ids!==ids || s.filter!==filter ||
    s.selection?.ids!==selection?.ids || s.selection?.primaryId!==selection?.primaryId ||
    s.selection?.roll!==selection?.roll);
  const step=text.trim() ? Number(text) : NaN;
  const preview=useMemo(()=>{
    if (!s) return {};
    try {return {plan:planRegionTranspose(s,step)};}
    catch(e){return {error:message(e)};}
  },[s,step]);
  const p=preview.plan, warnings=!!p && !!step && !!(p.outside || s?.references || s?.pitchBend || s?.implicitChannelRows.length);
  const problem=stale ? '工程或选区已变化，请重新打开。' : load.error || preview.error || error;
  const change=(v:string)=>{setText(v);setAccepted(false);setError('');};
  const submit=!!p && !problem && !!step && (!warnings || accepted);
  const bounded=s && s.commonMin<=s.commonMax, nearest=s && Math.max(s.commonMin,Math.min(s.commonMax,0));
  const best=useMemo(()=>s && !bounded ? leastOutsideShifts(s):undefined,[s,bounded]);
  return <Modal title={selection?'所选音符统一移调':'片段统一移调'} onClose={close}>
    <form className="modal-body source-edit transpose-edit" onSubmit={e=>{
      e.preventDefault();
      if (submit) try {apply(p,accepted);}catch(e){setError(message(e));}
    }}>
      {s && !stale && <>
        <div className="transpose-controls">
          <label>移动半音<input type="number" min={-127} max={127} step={1} required value={text}
            onChange={e=>change(e.target.value)}/></label>
          <div>{[-12,-1,1,12].map(by=><button key={by} type="button" disabled={!Number.isInteger(step) || Math.abs(step+by)>127}
            aria-label={'再移动 '+signed(by)+' 半音'} onClick={()=>change(String(step+by))}>{signed(by)}</button>)}</div>
        </div>
        {p && <section role="status">
          <b>{s.rows.length} 轨 · {s.clips} 个片段 · {s.noteIds.size} 个旋律音符</b>
          <div><span>音高范围</span><span>{noteName(s.lowest)}–{noteName(s.highest)} → {noteName(s.lowest+step)}–{noteName(s.highest+step)}</span></div>
          <div><span>超出音符盒范围</span><span>{p.before} → {p.outside} 个</span></div>
          <div><span>共同可用移调量</span><span>{!bounded?'无共同范围':s.commonMin===s.commonMax?'仅 '+signed(s.commonMin)+' 半音':
            signed(s.commonMin)+' 至 '+signed(s.commonMax)+' 半音'}</span></div>
          <details>
            <summary>查看各轨超域数量</summary>
            <ul>
              {p.range.map(r=><li key={r.trackId}><span title={r.name}>{r.name}</span>
                <span className={r.after?'warning':''}>{r.before} → {r.after} / {r.count}</span></li>)}
            </ul>
          </details>
        </section>}
        {bounded && nearest!==undefined && nearest!==step && <div className="transpose-suggest">
          <button type="button" onClick={()=>change(String(nearest))}>{nearest?'预览最近可用值 '+signed(nearest):'还原到 0'}</button>
        </div>}
        {!bounded && <section className="transpose-fallback">
          {!best ? <p>选中音符的跨度超过 NBS 键位范围（21–108），无法整体无损导出。请改选单独声部。</p> : <>
            <p>无法全部落在音域内。只用一个移调量，最少仍有 <b>{best.outside}</b> 个超域。
              {best.nearest[0]===0?'保留原调已是最少。':'只预览，不会自动换八度。'}</p>
            <div className="transpose-suggest">{best.nearest.map(by=>
              <button key={by} type="button" disabled={step===by} onClick={()=>change(String(by))}>
                {by?'预览 '+signed(by)+' 半音':'还原到 0'}
              </button>)}</div>
          </>}
        </section>}
        {!!s.drums && <p>保留 {s.drums} 个打击乐音符（含鼓组与明确指定的第 10 通道）。</p>}
        {!!(s.silent+s.cropped) && <p>保留 {[s.cropped && s.cropped+' 个裁剪范围外音符',s.silent && s.silent+' 个静默音符'].filter(Boolean).join('、')}。</p>}
        <p>按各音符的乐器根音 ±12 半音检查，计入微调。{s.selection?'只改选中的旋律音符，片段内其余音符不变':'应用后直接改写选中片段内的音高'}，可一步撤销。</p>
        {!!s.implicitChannelRows.length && <p className="warning">「{s.implicitChannelRows.slice(0,3).join('、')}」{s.implicitChannelRows.length>3?'等 '+s.implicitChannelRows.length+' 条':''}普通轨也会移调。导出 MIDI 时它们按轨序落到第 10 通道，可能作为打击乐播放。</p>}
        {s.references && <p className="warning">和弦与调号标记不会跟随移调，请另行核对。</p>}
        {s.pitchBend && <p className="warning">弯音与控制消息保留原样，不计入静态音域检查。</p>}
        {!!p?.outside && <p className="warning">当前预览有 {p.outside} 个音符超域。原版播放可能受限，不会自动换八度。</p>}
        {warnings && <label className="transpose-accept">
          <input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>已核对提示，仍按 {signed(step)} 半音移调
        </label>}
      </>}
      {problem && <p role="alert">{problem}</p>}
      <div className="button-row end">
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="primary" disabled={!submit}>应用移调</button>
      </div>
    </form>
  </Modal>;
}
