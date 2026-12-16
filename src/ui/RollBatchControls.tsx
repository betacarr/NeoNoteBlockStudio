import { useMemo, useState } from 'react';
import type { MultiRoll } from '../core/multi-roll';
import { constrainVelocityDelta, velocityBounds, type VelocityMode } from '../core/note-velocity';
import './RollBatchControls.css';

type Props = {
  roll?: MultiRoll;
  ids: ReadonlySet<string>;
  division: number;
  onVelocity: (value: number, mode: VelocityMode) => void;
  onQuantize: (strength: number, swing: number) => void;
};

const percent = (value: number) => Math.round(value * 1000) / 10;
const spanText = (low: number, high: number) =>
  low === high ? percent(low) + '%' : percent(low) + '–' + percent(high) + '%';

/** Projected IDs must never be resolved against whichever single pattern is
 * active in the track inspector. Only controls valid across sources live here. */
export function RollBatchControls({roll, ids, division, onVelocity, onQuantize}: Props) {
  const summary = useMemo(() => {
    if (!roll) return;
    const owners = new Set<string>(), notes = [];
    for (const id of ids) {
      const hit = roll.byId.get(id);
      if (!hit || hit.source.locked) return;
      owners.add(hit.source.region.id);
      notes.push(hit.original);
    }
    const bounds = velocityBounds(notes);
    return bounds && { ...bounds, count: owners.size };
  }, [roll, ids]);
  if (roll && !summary) return null;
  return <div className="inspector-section roll-batch" aria-label="所选音符批量编辑">
    {summary && <>
      <div className="inspector-heading">{summary.count} 个片段 · {ids.size} 个音符</div>
      <VelocityForm bounds={summary} onApply={onVelocity} />
    </>}
    <details className="extra">
      <summary>量化选项 · 1/{division}</summary>
      <form onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        onQuantize(Number(fields.get('strength')), Number(fields.get('swing')));
      }}>
        <label className="field"><span>强度 (%)</span><input type="number" name="strength" aria-label="量化强度" required min={0} max={100} step={1} defaultValue={100}/></label>
        <label className="field"><span>摇摆 (%)</span><input type="number" name="swing" aria-label="量化摇摆" required min={25} max={75} step={1} defaultValue={50}/></label>
        <p>50% 为直拍。只移动起音，保留时值。</p>
        <button type="submit" aria-label="应用选择性量化">应用量化</button>
      </form>
    </details>
  </div>;
}

function VelocityForm({bounds, onApply}: {
  bounds: {minimum:number; maximum:number};
  onApply: Props['onVelocity'];
}) {
  const [mode, setMode] = useState<VelocityMode>('relative');
  const [text, setText] = useState('0');
  const relative = mode === 'relative', amount = Number(text) / 100;
  const valid = text !== '' && Number.isFinite(amount) && amount >= (relative ? -1 : 0) && amount <= 1;
  const delta = valid && relative ? constrainVelocityDelta(bounds, amount) : 0;
  const min = relative ? bounds.minimum + delta : amount;
  const max = relative ? bounds.maximum + delta : amount;
  const changed = valid && (min !== bounds.minimum || max !== bounds.maximum);
  return <form onSubmit={event => {
    event.preventDefault();
    if (changed) onApply(relative ? delta : amount, mode);
  }}>
    <label className="field"><span>力度</span>
      <select aria-label="力度调整方式" value={mode} onChange={event => {
        const next = event.currentTarget.value as VelocityMode;
        setMode(next); setText(next === 'relative' ? '0' : String(percent(bounds.maximum)));
      }}>
        <option value="relative">相对增减</option><option value="absolute">统一设为</option>
      </select>
    </label>
    <label className="field"><span>{relative ? '增减百分点' : '目标 (%)'}</span>
      <input type="number" aria-label="所选音符力度数值" min={relative ? -100 : 0} max={100} step={.1} required value={text}
        onChange={event => setText(event.currentTarget.value)}/>
    </label>
    <p aria-live="polite">{spanText(bounds.minimum,bounds.maximum)}
      {changed && ' → ' + spanText(min,max)}
      {valid && relative && delta !== amount && '（已达边界）'}</p>
    <button type="submit" disabled={!changed}>应用力度</button>
  </form>;
}
