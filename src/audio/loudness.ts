// Stereo BS.1770 K-weighting, 400 ms blocks, 100 ms hop and two-stage gating.
function biquad(b: number[], a: number[]) {
  let s1 = 0,
    s2 = 0;
  return (x: number) => {
    const y = b[0] * x + s1;
    s1 = b[1] * x - a[1] * y + s2;
    s2 = b[2] * x - a[2] * y;
    return y;
  };
}
function kWeight(rate: number) {
  let k = Math.tan((Math.PI * 1681.974450955533) / rate),
    q = 0.7071752369554196;
  const high = 10 ** (3.999843853973347 / 20),
    mid = high ** 0.4996667741545416;
  let d = 1 + k / q + k * k;
  const shelf = biquad(
    [(high + (mid * k) / q + k * k) / d, (2 * (k * k - high)) / d, (high - (mid * k) / q + k * k) / d],
    [1, (2 * (k * k - 1)) / d, (1 - k / q + k * k) / d],
  );
  k = Math.tan((Math.PI * 38.13547087602444) / rate);
  q = 0.5003270373238773;
  d = 1 + k / q + k * k;
  const hp = biquad([1, -2, 1], [1, (2 * (k * k - 1)) / d, (1 - k / q + k * k) / d]);
  return (x: number) => hp(shelf(x));
}
export function measurePcm(channels: Float32Array[], sampleRate: number) {
  const hop = Math.round(sampleRate / 10),
    energy: number[] = [],
    filters = channels.map(() => kWeight(sampleRate));
  let peak = 0,
    sum = 0,
    clippedFrames = 0;
  for (let i = 0; i < channels[0].length; i++) {
    let clipped = false;
    for (let ch = 0; ch < channels.length; ch++) {
      const x = channels[ch][i];
      peak = Math.max(peak, Math.abs(x));
      clipped ||= Math.abs(x) > 1;
      const y = filters[ch](x);
      sum += y * y;
    }
    if (clipped) clippedFrames++;
    if ((i + 1) % hop === 0) {
      energy.push(sum / hop);
      sum = 0;
    }
  }
  const db = (power: number) => -0.691 + 10 * Math.log10(power),
    blocks: number[] = [];
  for (let i = 3; i < energy.length; i++) {
    const e = (energy[i - 3] + energy[i - 2] + energy[i - 1] + energy[i]) / 4;
    if (db(e) >= -70) blocks.push(e);
  }
  const mean = (rows: number[]) => rows.reduce((a, b) => a + b, 0) / rows.length;
  const gate = mean(blocks) / 10,
    kept = blocks.filter((v) => v >= gate);
  return {
    duration: channels[0].length / sampleRate,
    peak,
    peakDbFS: peak ? 20 * Math.log10(peak) : null,
    lufs: kept.length ? db(mean(kept)) : null,
    clippedFrames,
  };
}
