import { describe, expect, it } from 'vitest';
import { createMeterMap } from '../src/core/meter';

const meter = createMeterMap({ppq:960,timeSignatures:[{tick:0,numerator:4,denominator:4}]});

describe('Selective note quantization, in project time', () => {
  it('leaves the existing snap decision intact at defaults, allowing no-op strength', () => {
    for (const tick of [0,1,117,120,230,239,360,735,3765,3840,3950]) {
      expect(meter.quantize(tick,240)).toBe(meter.snap(tick,240));
      expect(meter.quantize(tick,240,0,60)).toBe(tick);
    }
  });
  it('moves the offbeat within each pair and applies strength once', () => {
    expect(meter.quantize(230,240,100,60)).toBe(288);
    expect(meter.quantize(230,240,50,60)).toBe(259);
    expect(meter.quantize(3020,240,50,60)).toBe(2950);
    expect(meter.quantize(3840+230,240,100,60)).toBe(3840+288);
    expect(meter.quantize(119,240,100,25)).toBe(120);
    expect(meter.quantize(360,240,100,75)).toBe(360);
  });
  it('restarts on meter changes and exact bar origins without drifting on fractional divisions', () => {
    const short = createMeterMap({ppq:960,timeSignatures:[{tick:0,numerator:4,denominator:4},{tick:350,numerator:3,denominator:4}]});
    expect(short.quantize(345,240,100,60)).toBe(350);
    expect(short.quantize(350+230,240,100,60)).toBe(350+288);
    const odd = createMeterMap({ppq:97,timeSignatures:[{tick:0,numerator:4,denominator:4}]});
    for (const b of [1,99,678]) {
      expect(odd.quantize(b*388+25,24.25,100,60)).toBe(b*388+29);
    }
  });
  it('refuses invalid controls', () => {
    for (const strength of [NaN,-1,101]) expect(()=>meter.quantize(20,240,strength)).toThrow();
    for (const swing of [Infinity,24,76]) expect(()=>meter.quantize(20,240,100,swing)).toThrow();
  });
});
