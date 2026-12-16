import { DotsThree } from '@phosphor-icons/react';
import { noteName } from '../core/instruments';
import { pianoRowHeaderWidth, visibleDrumRows, type DrumRowLabel } from './piano-view';

export interface DrumRowTarget { midi: number; x: number; y: number }

export function DrumRowHeaders({rows, editing, viewport, height, top, onScroll, onPlay, onEdit, onSelect}: {
  rows: DrumRowLabel[];
  editing?: number;
  viewport: {y:number; rowHeight:number};
  height: number;
  top: number;
  onScroll: (delta:number) => void;
  onPlay: (midi:number) => void;
  onEdit?: (target: DrumRowTarget) => void;
  onSelect?: (midi:number,event:React.MouseEvent) => void;
}) {
  const {y, rowHeight} = viewport;
  return <div role="list" aria-label="GM 触发行（MIDI 从高到低）" className="drum-row-headers"
    style={{position:'absolute',left:0,top,width:pianoRowHeaderWidth(true),height,clipPath:'inset(0 -100vw 0 0)'}}
    onWheel={event=>{event.stopPropagation();onScroll(event.deltaY);}}>
    {visibleDrumRows(rows,y,rowHeight,height).map(row=>{
      const midi = row.midi, name = row.mappingName ?? '未映射';
      const edit = (el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        onEdit?.({midi,x:rect.right+6,y:rect.top+rect.height/2});
      };
      const range = row.range === 'in' ? '全部实际子音符在原版音域内' : row.range === 'mixed' ? '部分实际子音符超出原版音域' : row.range === 'out' ? '全部实际子音符超出原版音域' : '未映射：没有实际输出';
      return <div key={midi} role="listitem" data-testid="drum-row-header" className="drum-row-header"
        data-editing={editing===midi} data-midi={midi} data-mapped={row.mapped} data-range={row.range ?? 'unmapped'} data-condensed={rowHeight<18}
        title={`${name} · GM ${row.label} · ${noteName(midi)} / MIDI ${midi} · ${range}\n${onEdit ? row.mapped ? '左键试听 · 右键编辑映射' : '点击新建映射' : '轨道已锁定'}${onSelect ? '\nCtrl / ⌘ 切换同键音符 · Shift 追加连续触发键' : ''}`}
        style={{position:'absolute',left:0,top:(127-midi)*rowHeight-y,height:rowHeight,width:'100%'}}
        onContextMenu={e=>{e.preventDefault();e.stopPropagation();edit(e.currentTarget);}}
        onKeyDown={e=>{
          if(e.key==='ContextMenu'||(e.key==='F10'&&e.shiftKey)){
            e.preventDefault();e.stopPropagation();edit(e.currentTarget);
          }
        }}>
        <button type="button" className="drum-row-play" disabled={!row.mapped&&!onEdit}
          onPointerDown={event=>{
            if (onSelect && (event.shiftKey || event.ctrlKey || event.metaKey)) event.preventDefault();
          }}
          onClick={e=>{
            if (onSelect && (e.shiftKey || e.ctrlKey || e.metaKey)) {
              onSelect(midi,e);
              return;
            }
            if (row.mapped) onPlay(midi); else edit(e.currentTarget.parentElement!);
          }}>
          <span className="drum-row-midi">{midi}</span>
          <span className="drum-row-name">{name}</span>
          <span className="drum-row-key">{noteName(midi)}</span>
        </button>
        {onEdit && <button className="drum-row-more" type="button" aria-label={`${row.mapped?'编辑':'新建'}映射 MIDI ${midi}`}
          onClick={e=>edit(e.currentTarget.parentElement!)}><DotsThree size={16}/></button>}
      </div>;
    })}
  </div>;
}
