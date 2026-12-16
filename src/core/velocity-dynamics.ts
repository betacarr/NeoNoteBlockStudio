/** All values are normalized, except for the multiplier: 0 = fixed level,
 * 1 = no change, 2 = double the deviation around a user-chosen pivot. */
export interface DynamicsCommand {
  kind:'dynamics'; ratio:number; pivot:number; lower:number; upper:number;
}

/** A monotone note transform, not a mix-bus compressor. A lower limit of zero
 * means leave the natural floor alone; a sounding note must not become a mute.
 * Never round-trip source values through integer percentages or MIDI bytes. */
export function velocityTransfer({ratio,pivot,lower,upper}:DynamicsCommand) {
  if (![ratio,pivot,lower,upper].every(Number.isFinite) || ratio<0 || ratio>2)
    throw new Error('动态比例须在 0% 到 200% 之间，请填写完整数值。');
  if (pivot<.01 || pivot>1) throw new Error('中心力度须在 1% 到 100% 之间。');
  if (lower<0 || lower>1 || upper<.01 || upper>1 || lower>upper)
    throw new Error('下限须在 0% 到上限之间，上限须在 1% 到 100% 之间。');
  return (input:number) => {
    if (!Number.isFinite(input) || input<0 || input>1) throw new Error('原始力度无效。');
    if (input===0) return {value:0,limited:false};
    const raw=ratio===1 ? input : pivot+ratio*(input-pivot);
    const value=Math.min(upper,Math.max(lower,Math.min(input,1/127),raw));
    return {value,limited:Math.abs(value-raw)>1e-12};
  };
}
