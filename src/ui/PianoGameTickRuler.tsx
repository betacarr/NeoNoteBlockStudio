import { useId, type CSSProperties } from 'react';
import type { GamePoint } from '../agent/activity-types';
import type { TempoMap } from '../core/time';
import { noteName } from '../core/instruments';
import { pianoGameMarkerGroups, pianoGameRulerMarks, type PianoGameInspection } from './piano-game-tick';
import './PianoGameTickRuler.css';

interface Props {
  inspection: PianoGameInspection;
  tempo?: TempoMap;
  width: number;
  keyboardWidth: number;
  scrollX: number;
  scale: number;
  onLocate: (point: GamePoint) => void;
  onClose?: () => void;
}

function milliseconds(value: number) {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)} ms`;
}

export function PianoGameTickRuler({ inspection, tempo, width, keyboardWidth, scrollX, scale, onLocate, onClose }: Props) {
  const id = useId();
  const xAt = (tick: number) => keyboardWidth + tick * scale - scrollX;
  const start = scrollX / scale, end = (scrollX + width - keyboardWidth) / scale;
  const groups = pianoGameMarkerGroups(inspection, tempo, xAt, keyboardWidth + 7, width - 14);
  const marks = tempo ? pianoGameRulerMarks(inspection, tempo, { start, end }, scale) : [];
  const tooltipWidth = Math.min(234, Math.max(96, width - 12));
  let lastLabelX = -Infinity;
  return <div className="agent-game-ruler" data-testid="agent-game-tick-ruler" role="group" aria-label={`Game Tick 标尺，${inspection.targetTps} TPS`}
    onKeyDown={event => { if (event.key === 'Escape' && onClose) { event.stopPropagation(); onClose(); } }}>
    <div className="agent-game-ruler-key" title={`Game Tick · ${inspection.targetTps} TPS`} style={{ width: keyboardWidth }}><b>Game Tick</b><span>{inspection.targetTps} TPS</span></div>
    {marks.map(mark => {
      const x = xAt(mark.tick);
      const spacing = String(mark.gameTick).length * 7 + 16;
      const label = x - lastLabelX >= spacing && x + spacing < width;
      if (label) lastLabelX = x;
      return <span key={mark.gameTick} className="agent-game-ruler-line" data-major={label} style={{ left: x }} aria-hidden="true">{label && <span>{mark.gameTick}</span>}</span>;
    })}
    {groups.map(({ x, points, collision }, index) => {
      const point = points.find(point => point.distinctOnsetsAtGameTick > 1) ?? points[0];
      const pitches = points.length === 1 ? `MIDI ${point.midi}` : `${points.length} 个音符`;
      const kind = collision ? '起音碰撞' : point.notesAtGameTick > 1 ? '和弦' : '起音';
      const caption = `Game Tick ${point.gameTick} · ${kind} · ${pitches}`;
      const tooltip = `${id}-game-${index}`;
      return <div key={`${point.regionId}:${point.id}:${point.absoluteTick}`} className="agent-game-ruler-marker" data-collision={collision} style={{ left: x }}>
        <button type="button" data-testid="agent-game-tick-marker" aria-label={`定位 ${caption}`} aria-describedby={tooltip} onClick={() => onLocate(point)}><span aria-hidden="true" /></button>
        <div className="agent-game-ruler-tooltip" data-testid="agent-game-tick-tooltip" id={tooltip}
          role="tooltip" style={{ width: tooltipWidth, '--agent-tip-offset': `${Math.max(2, Math.min(width - tooltipWidth - 2, x - tooltipWidth / 2)) - x}px` } as CSSProperties}>
          <strong>{caption}</strong><small>{inspection.targetTps} TPS · MIDI tick → Game Tick</small>
          {points.slice(0, 5).map(item => <span key={`${item.id}:${item.absoluteTick}`}>{noteName(item.midi)} ({item.midi}) · {item.absoluteTick} → {item.gameTick} · {milliseconds(item.errorMs)}</span>)}
          {points.length > 5 && <small>另有 {points.length - 5} 个音符</small>}
        </div>
      </div>;
    })}
    {onClose && <button type="button" className="agent-game-ruler-close" data-testid="agent-game-tick-close" aria-label="关闭 Game Tick 标尺" title="关闭 Game Tick 标尺 · Esc" onClick={onClose}>×</button>}
  </div>;
}
