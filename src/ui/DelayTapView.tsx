import { memo, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { previewDelayTaps } from '../core/delay';
import type { DelayEffect } from '../core/types';

const PAGE = 5;
const messages = {
  disabled: 'Delay 已旁路。',
  silent: '每次保留或回声力度为零，没有回声。',
  invalid: '请检查时间和声像设置。',
  short: '这个例子没有回声。试试缩短间隔或延长尾音。',
  limit: '单音超过 4096 声，请增大间隔或缩短尾音。',
};
const number = (v: number, places = 3) => String(Number(v.toFixed(places)));
const percent = (v: number) => v > 0 && v < .00001 ? '<0.001%' : number(v * 100) + '%';
const side = (pan: number) => pan === 0 ? '中' : pan < 0 ? '左' : '右';
const panLabel = (pan: number) => side(pan) + (pan ? ' ' + percent(Math.abs(pan)) : '');
const barLabel = (gain: number) => gain < .01 ? '<1' : String(Math.round(gain * 100));

interface DelayTapViewProps {
  effect: DelayEffect;
  duration: number;
  dryPan: number;
  selected: boolean;
}

/** A bounded, read-only view. Inspecting a different tap never focuses the
 * piano roll, auditions or commits a project/selection change. */
export const DelayTapView = memo(function DelayTapView({effect, duration, dryPan, selected}: DelayTapViewProps) {
  const {state,taps} = useMemo(()=>previewDelayTaps(effect,duration,dryPan), [effect,duration,dryPan]);
  const [cursor, setCursor] = useState(0);
  if (state !== 'ready') return <p className="delay-hint delay-tap-notice" role="status">{messages[state]}</p>;
  const count = taps.length, index = Math.min(cursor,count-1), current = taps[index];
  const start = index - (index % PAGE);
  const time = (v: number) => effect.timeUnit === 'beats' ? number(v,7)+' 拍' : number(v*1000,4)+' ms';
  const label = (t: typeof current) => '回声 '+t.tap+'，+'+time(t.elapsed)+'，力度 '+percent(t.factor)+'，'+panLabel(t.pan);
  const move = (i: number) => setCursor(Math.max(0,Math.min(count-1,i)));
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const destinations: Record<string,number> = {ArrowLeft:index-1, ArrowDown:index-1, ArrowRight:index+1, ArrowUp:index+1,
      Home:0, End:count-1, PageUp:index-PAGE, PageDown:index+PAGE};
    if (!Object.hasOwn(destinations,event.key)) return;
    event.preventDefault();event.stopPropagation();move(destinations[event.key]);
  };
  return <figure className="delay-tap-view" aria-label="逐次回声" data-count={count}>
    <figcaption title={selected?'取选区第一枚音符的时值与声像':'以当前轨上的一拍音符为例'}>
      <span>{selected?'选中原音':'示例原音'}</span><span>{time(duration)} · {panLabel(dryPan)}</span>
    </figcaption>
    <div className="delay-tap-strip" role="slider" tabIndex={0} aria-label="查看第几声回声"
      aria-valuemin={1} aria-valuemax={count} aria-valuenow={index+1} aria-valuetext={label(current)} onKeyDown={navigate}>
      {taps.slice(start,start+PAGE).map((tap,i)=><span key={tap.tap} className="delay-tap-column" aria-hidden="true"
        title={label(tap)} data-active={index===start+i} data-wet-tap={tap.tap} data-gain={tap.factor} data-pan={tap.pan}
        data-elapsed={tap.elapsed} onClick={e=>{e.currentTarget.parentElement?.focus({preventScroll:true});move(start+i);}}>
        <span>{side(tap.pan)}</span>
        <span className="delay-tap-meter"><i style={{height:tap.factor*100+'%'}} /></span>
        <span>{barLabel(tap.factor)}%</span>
      </span>)}
    </div>
    <div className="delay-tap-navigation">
      {count>PAGE && <button type="button" aria-label="上一页回声" disabled={start===0} onClick={()=>move(start-PAGE)}>‹</button>}
      <span>{current.tap}/{count} · +{time(current.elapsed)}</span>
      {count>PAGE && <button type="button" aria-label="下一页回声" disabled={start+PAGE>=count} onClick={()=>move(start+PAGE)}>›</button>}
    </div>
    <div className="delay-tap-details" title="以原音力度为 100%，不含导出舍入或游戏距离衰减。">{percent(current.factor)} · {panLabel(current.pan)}</div>
  </figure>;
});
