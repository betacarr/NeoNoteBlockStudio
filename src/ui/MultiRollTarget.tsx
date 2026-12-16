import { useMemo } from 'react';
import type { MeterMap } from '../core/meter';
import type { MultiRoll, RollSource } from '../core/multi-roll';

interface Props {
  roll: MultiRoll;
  meter: MeterMap;
  onChange: (source: RollSource) => void;
  isolated: boolean;
  onToggle: () => void;
}

/** Number the selected regions in stable project order, not paint order:
 * the primary is painted last, so moving it must not renumber its siblings. */
export function MultiRollTarget({ roll, meter, onChange, isolated, onToggle }: Props) {
  const { primary } = roll;
  const picker = useMemo(() => {
    let summary = '', detail = '';
    const options = roll.sources.map((source, i) => {
      const { region, track, pattern, linked, locked } = source;
      const position = meter.format(region.start);
      const name = track.name + ' · ' + (region.name || pattern.name);
      const ordinal = '#' + (i + 1);
      // Keep native type-ahead by track in the open picker. Put the short
      // identity before the names only in the closed, ellipsized control.
      const full = [name, position, ordinal, linked && '联动', locked && '锁定'].filter(Boolean).join(' · ');
      if (source === primary) {
        summary = [ordinal, position, name].join(' · ');
        detail = full;
      }
      return <option key={region.id} value={region.id}>{full}</option>;
    });
    return { options, summary, detail };
  }, [roll.sources, primary, meter]);
  const warning = roll.problem || (primary.locked ? '已锁定' : primary.linked ? (isolated ? '关联只读' : '关联副本同步') : '');
  const detail = picker.detail + '\n' + (warning || '音符按播放头粘贴到这一片段；原音高和间隔不变，默认音色跟随目标轨道');
  return <div className="multi-roll-target">
    <button type="button" className="target-scope" onClick={onToggle} disabled={!!roll.problem}
      aria-label={isolated ? '返回多片段' : '仅显示写入片段'} aria-pressed={isolated}
      title={isolated ? '恢复全部片段和原写入目标（Esc）' : '仅显示写入片段，也可双击音符聚焦其来源'}>
      {isolated && '返回 '}{roll.sources.length} 片段
    </button>
    <label>
      <span className="write-label">写入<span className="paste-hint"> / 粘贴</span></span>
      <select aria-label="钢琴卷帘写入片段" title={detail} style={{ borderLeft: '3px solid ' + primary.color }}
        value={primary.region.id} onChange={event => {
          const next = roll.sources.find(source => source.region.id === event.currentTarget.value);
          if (next) onChange(next);
        }}>
        {/* Native base-select trigger. Its inert contents can ellipsize
            independently without pushing the picker arrow over the next tool. */}
        <button type="button" className="target-summary" aria-hidden="true" tabIndex={-1}>
          {picker.summary}
        </button>
        {picker.options}
      </select>
      {warning && <span className="target-warning" title={warning}>{roll.problem ? '超出音符上限' : warning}</span>}
    </label>
  </div>;
}
