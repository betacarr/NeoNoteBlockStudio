import { useMemo, useState } from 'react';
import { planPhraseAudition, type PhraseSource } from '../audio/phrase-audition';
import { createMeterMap } from '../core/meter';
import { usePhrasePlayback, type PhraseOutput } from './usePhrasePlayback';
import { Modal } from './Modal';
import './RegionSourceEditor.css';

interface Props extends PhraseSource,PhraseOutput { close:()=>void }
const describe=(e:unknown)=>e instanceof Error ? e.message : String(e);

export function PhraseAudition(props:Props) {
  const {project,visible,selection:a,native,close}=props;
  const [source]=useState(()=>({project,visible,selection:a,native}));
  const b=source.selection;
  const stale=source.project!==project || source.visible!==visible || source.native!==native ||
    (a.kind==='notes' ? b.kind!=='notes' || a.primaryId!==b.primaryId || a.ids!==b.ids || a.roll!==b.roll :
      b.kind!=='clips' || a.regions!==b.regions || a.audio!==b.audio);
  const [include,setInclude]=useState(false);
  const {error,stage,stop,listen}=usePhrasePlayback(props,stale);
  const result=useMemo(()=>{
    try {
      const p=planPhraseAudition(source,include,source.native),meter=createMeterMap(source.project);
      return {p,start:meter.format(p.first),end:meter.format(p.last)};
    } catch(e) { return {error:describe(e)}; }
  },[source,include]);
  const {p}=result;
  const problem=stale ? '工程或选区已变化，请重新打开。' : result.error || error;
  function play() { if (p?.voices && !stale) void listen(()=>p); }
  return <Modal title="试听所选乐句" onClose={close}>
    <div className="modal-body source-edit">
      {p && !stale && <section>
        <b>{p.count} 次所选起音 · {p.tracks} 轨 · {p.duration.toFixed(2)} 秒</b>
        <div><span>原谱位置</span><span>{result.start} → {result.end}</span></div>
        <div><span>含映射与回声</span><span>{p.voices} 次有效触发</span></div>
        <div><span>原有静音 / 零力度</span><span>{p.muted} / {p.zero}</span></div>
      </section>}
      {(p?.muted || include) && !stale ? <label><input type="checkbox" checked={include}
        onChange={e=>{stop();setInclude(e.target.checked);}}/> 临时包含静音项</label> : null}
      <p>只听所选 MIDI，忽略其它轨道的独奏。不播放参考音频，不改播放头、循环和混音。保留开头留白、轨道音量和原速变化，回声可在选段结束后继续。</p>
      {p && !p.voices && !stale && <p>没有可发声的起音。零力度和音量为零的轨道不会自动调高。</p>}
      {problem && <p role="alert">{problem}</p>}
      <p role="status">{stale?'已停止':stage==='loading'?'正在准备试听…':stage==='playing'?'正在试听':stage==='ended'?'试听结束':'就绪'}</p>
      <div className="button-row end">
        <button type="button" onClick={close}>完成</button>
        <button type="button" disabled={stale || (stage!=='playing' && stage!=='loading')} onClick={stop}>停止试听</button>
        <button type="button" className="primary" disabled={stale || !p?.voices || stage==='loading'}
          onClick={()=>void play()}>{stage==='playing'?'重新试听':'播放选段'}</button>
      </div>
    </div>
  </Modal>;
}
