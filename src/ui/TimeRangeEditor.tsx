import { useDeferredValue, useMemo, useState } from 'react';
import { createMeterMap } from '../core/meter';
import { createTempoMap } from '../core/time';
import { planTimeRange, type TimeOperation, type TimePlan } from '../core/time-range-edit';
import type { Project } from '../core/types';
import { Modal } from './Modal';
import './TimeRangeEditor.css';

const actions: Record<TimeOperation, { label: string; help: string }> = {
  copy: { label: '复制插入', help: '新片段可独立编辑。原内容留在时间轴上，插入点及之后全部后移。' },
  move: { label: '移动区段', help: '取出整段并合拢原位置，再插到指定位置的原内容之前。总时长不变。' },
  gap: { label: '插入空白', help: '按循环的拍长留白，沿用插入点的速度和拍号。保留范围，暂停循环。' },
  remove: { label: '删除并合拢', help: '删除范围内的内容并清除循环。右端点上的音符保留，后续内容前移。' },
};
type Destination = 'end' | 'head' | 'bar';

function Preview({ plan, operation }: { plan: TimePlan; operation: TimeOperation }) {
  const { project, target, shift, affectedTracks, cuts, regionIds, length } = plan;
  const meter = createMeterMap(project), tempo = createTempoMap(project);
  const end = target + length;
  const position = (tick: number) => {
    const current = meter.at(tick);
    return tempo.at(tick).bpm.toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' BPM · ' + current.numerator + '/' + current.denominator;
  };
  return <div className="time-range-preview" role="status" data-testid="time-range-preview" data-target={target} data-shift={shift}>
    <div><span>{operation === 'remove' ? '合拢位置' : '编排后范围'}</span>
      <strong>{meter.format(target)}{operation !== 'remove' && ' → ' + meter.format(end)}</strong></div>
    <div><span>{operation === 'remove' ? '接续速度与拍号' : '进入 → 接续'}</span>
      <b>{position(target)}{operation !== 'remove' && ' → ' + position(end)}</b></div>
    <div><span>影响</span><b>{affectedTracks} 轨{cuts > 0 && ' · 拆分 ' + cuts + ' 处'}
      {regionIds.length > 0 && ' · ' + (operation === 'copy' ? '复制 ' : '移动 ') + regionIds.length + ' 个片段'}</b></div>
    {shift !== 0 && <div><span>后续变化</span><b>{shift > 0 ? '后移 ' : '前移 '}{Math.abs(shift)} ticks
      {operation !== 'remove' && ' · ' + (tempo.seconds(end) - tempo.seconds(target)).toFixed(3) + ' 秒'}</b></div>}
  </div>;
}

export function TimeRangeEditor({ project, playhead, onApply, close }: {
  project: Project; playhead: number; onApply: (source: Project, plan: TimePlan, label: string) => void;
  close: () => void;
}) {
  const [source] = useState(project), [head] = useState(() => Math.round(playhead));
  const [operation, setOperation] = useState<TimeOperation>('copy');
  const [where, setWhere] = useState<Destination>('end');
  const meter = useMemo(() => createMeterMap(source), [source]);
  const [bar, setBar] = useState(() => String(meter.at(head).bar));
  const { cycle } = source;
  const destination = where === 'end' ? cycle?.end : where === 'head' ? head :
    /^[1-9]\d{0,12}$/.test(bar) ? meter.tickAt(Number(bar), 1, 0) : undefined;
  const pending = useDeferredValue(destination);
  const plan = useMemo(() => cycle && planTimeRange(source, { operation, start: cycle.start, end: cycle.end, destination: pending }),
    [source, operation, cycle, pending]);
  const stale = source !== project, busy = pending !== destination;
  const partial = cycle && [cycle.start, cycle.end, ...(operation !== 'remove' && destination !== undefined && Number.isFinite(destination) && destination >= 0 && destination <= 1e12 ? [destination] : [])]
    .some(tick => meter.at(tick).barStart !== tick);
  const reason = stale ? '工程已变化，请关闭后重新打开以确认范围。' : busy ? '正在检查区段…' :
    plan && !plan.ok ? plan.reason : '';
  const choose = (op: TimeOperation) => {
    setOperation(op);
    if (op === 'move' && where === 'end') setWhere('head');
  };
  return <Modal title="编排循环区段" onClose={close}>
    <div className="modal-body time-range-editor">
      {!cycle ? <p className="modal-intro">先在编曲标尺的上半部分拖出范围，或选中片段后设置循环，再打开这里。无需启动播放。</p> : <>
        <div className="time-range-source"><span>循环范围</span><strong>{meter.format(cycle.start)} → {meter.format(cycle.end)}</strong></div>
        <div className="time-range-actions" role="group" aria-label="编排方式">
          {(Object.keys(actions) as TimeOperation[]).map(op => <button type="button" key={op} aria-pressed={op === operation}
            onClick={() => choose(op)}>{actions[op].label}</button>)}
        </div>
        {operation !== 'remove' && <div className="time-range-target">
          <label>插入到<select aria-label="插入位置" value={where} onChange={e => setWhere(e.target.value as Destination)}>
            {operation !== 'move' && <option value="end">紧接循环末尾</option>}
            <option value="head">播放头 · {meter.format(head)}</option>
            <option value="bar">指定小节起点</option>
          </select></label>
          {where === 'bar' && <label>原第 <input aria-label="原时间轴小节" inputMode="numeric" maxLength={13} value={bar}
            onChange={e => setBar(e.target.value.trim())} /> 小节</label>}
        </div>}
        <p className="time-range-rule">{actions[operation].help}</p>
        {reason ? <p role="alert">{reason}</p> : plan?.ok && <Preview plan={plan} operation={operation}/>}
        {partial && !reason && <p className="time-range-warning">切口不在小节线。保留实际拍长，接续小节可能缩短或重新编号。</p>}
        <p className="field-hint">作用于全部轨道，含静音、折叠和隐藏轨。速度、拍号、标记、段落与和弦跟随。可一步撤销。</p>
      </>}
      <div className="button-row end"><button onClick={close}>{cycle ? '取消' : '关闭'}</button>
        {cycle && <button className="primary" disabled={!!reason || !plan?.ok}
          onClick={() => { if (plan?.ok && !reason) onApply(source, plan, actions[operation].label); }}>
          确认{actions[operation].label}</button>}
      </div>
    </div>
  </Modal>;
}
