import { useState } from 'react';
import { NBS_IMPORTED_TRACK_LIMIT } from '../core/nbs';
import type { inspectNbsHeader, NbsImportGrid, NbsImportOptions } from '../core/nbs';
import { Modal } from './Modal';
import './RegionSourceEditor.css';

interface Props {
  name:string;
  header:ReturnType<typeof inspectNbsHeader>;
  close:()=>void;
  apply:(options:NbsImportOptions)=>void;
}

export function NbsGridDialog({name,header,close,apply}:Props) {
  const [grid,setGrid]=useState<NbsImportGrid>(4);
  const [preserveLayers,setPreserveLayers]=useState(false);
  const tooMany=header.layerCount>NBS_IMPORTED_TRACK_LIMIT;
  const bpm=Math.round(header.ticksPerSecond*60000/grid)/1000;
  return <Modal title="按网格导入 NBS" onClose={close}>
    <form className="modal-body source-edit" onSubmit={e=>{e.preventDefault();apply({grid,preserveLayers});}}>
      <section>
        <div><span title={name}>{name}</span><span>v{header.version} · {header.layerCount} 层</span></div>
        <div><label htmlFor="nbs-input-grid">源谱每拍格数</label>
          <select id="nbs-input-grid" value={grid} onChange={e=>setGrid(Number(e.target.value) as NbsImportGrid)}>
            <option value={4}>4 格 · 常规打开</option>
            <option value={8}>8 格 · BPM ÷ 7.5</option>
            <option value={12}>12 格 · BPM ÷ 5</option>
          </select>
        </div>
        <div><span>文件头速度</span><output>{header.ticksPerSecond} 格/秒 → {bpm} BPM</output></div>
        <div><span>每格长度</span><span>1/{grid} 拍</span></div>
        <div>
          <label htmlFor="nbs-keep-layers">保留原始分层</label>
          <input type="checkbox" id="nbs-keep-layers" aria-describedby="nbs-keep-help" disabled={tooMany || !header.layerCount}
            checked={preserveLayers} onChange={event=>setPreserveLayers(event.target.checked)}/>
        </div>
        <p id="nbs-keep-help">{tooMany ? '原谱超过 1 万层，无法逐层建轨。' : !header.layerCount ? '原谱没有轨道。' :
          preserveLayers ? '每层各建一轨，包含空层。方便分别调整干声和各次回声。' :
          '默认合并状态相同的相邻同乐器层。想逐层编辑回声，可勾选此项。'}</p>
      </section>
      <p>同一文件，格数越多，每格占的拍子越短。只改变读谱的小节位置与 BPM，不改变实际起音秒数。开头如有 Tempo Changer，以其为准。</p>
      <p>文件未记录原制谱网格。若不确定，保留 4 格。只对本次生效，不会改原文件。</p>
      <div className="button-row end">
        <button type="button" onClick={close}>取消</button>
        <button type="submit" className="primary">导入工程</button>
      </div>
    </form>
  </Modal>;
}
