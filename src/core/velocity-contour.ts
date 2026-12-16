/** Relative note-on velocity automation. These controls exist only while the
 * editor is open; no new clip format, CC event or gain lane is serialized. */
export interface VelocityAnchor { tick: number; delta: number }
export const MAX_VELOCITY_ANCHORS = 64;

export function attackTicks(hits: ReadonlyArray<{tick:number}>) {
  // ShapeSource.selected is an ordered list of audible attacks in absolute time.
  const result:number[]=[];
  for (const {tick} of hits) if (tick!==result.at(-1)) result.push(tick);
  return result;
}

/** O(log n), with ties deliberately snapped to the earlier attack. */
export function nearestAttack(ticks: readonly number[], tick:number):number {
  if (!ticks.length || !Number.isFinite(tick)) throw new Error('找不到起音位置。');
  let l=0,r=ticks.length-1;
  while (l<r) {
    const mid=(l+r)>>>1;
    if (ticks[mid]<tick) l=mid+1;
    else r=mid;
  }
  return l && tick-ticks[l-1]<=ticks[l]-tick ? l-1 : l;
}

export function velocityInterpolator(ticks:readonly number[], points:readonly VelocityAnchor[]) {
  if (ticks.length<2) throw new Error('多点力度曲线需要至少两个不同的有效起音位置。');
  if (points.length<2 || points.length>MAX_VELOCITY_ANCHORS)
    throw new Error('请选择 2 至 '+MAX_VELOCITY_ANCHORS+' 个力度控制点。');
  if (points[0].tick!==ticks[0] || points.at(-1)!.tick!==ticks.at(-1))
    throw new Error('曲线首尾须对应选区的首尾起音。');
  for (const [i,p] of points.entries()) {
    if (!Number.isFinite(p.delta) || Math.abs(p.delta)>1)
      throw new Error('力度增减量须在 −100 到 +100 个百分点之间。');
    if (!Number.isFinite(p.tick) || p.tick<0 || ticks[nearestAttack(ticks,p.tick)]!==p.tick ||
        i>0 && points[i-1].tick>=p.tick)
      throw new Error('控制点须从左到右分别对准不同的起音位置。');
  }
  // Single scan over the sorted ticks, including chord notes and cropped clips.
  let next=1;
  return (tick:number) => {
    while (next<points.length-1 && tick>points[next].tick) next++;
    const prev=points[next-1], after=points[next];
    const f=(tick-prev.tick)/(after.tick-prev.tick);
    return (1-f)*prev.delta + f*after.delta;
  };
}
