import { describe, expect, it } from 'vitest';
import { fft } from '../sim/analysis';
import { synthesize } from './sounds';

const RATE = 48000;

/** Frequency [Hz] below which `share` of the energy lies. */
function energyBelow(x: Float32Array, share: number): number {
  const n = 1 << Math.ceil(Math.log2(x.length));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(x);
  fft(re, im);
  const power: number[] = [];
  for (let k = 0; k <= n / 2; k++) power.push(re[k] * re[k] + im[k] * im[k]);
  const total = power.reduce((a, b) => a + b, 0);
  let sum = 0;
  for (let k = 0; k < power.length; k++) {
    sum += power[k];
    if (sum >= share * total) return (k * RATE) / n;
  }
  return RATE / 2;
}

describe('synthesized sounds', () => {
  for (const id of ['clap', 'snare', 'guitar'] as const) {
    it(`${id}: the same every time, never clipped, and audible`, () => {
      const a = synthesize(id, RATE);
      const b = synthesize(id, RATE);
      expect(Array.from(a)).toEqual(Array.from(b));
      let peak = 0;
      for (const v of a) peak = Math.max(peak, Math.abs(v));
      expect(peak).toBeCloseTo(0.9, 5);
      expect(a.every(Number.isFinite)).toBe(true);
    });
  }

  it('keeps each sound where it belongs in frequency', () => {
    // Half the guitar's energy lies below 1 kHz (its strings run from 82 to 330 Hz; measured
    // 661 Hz with the harmonics), half the clap's around its 1.4 kHz band, and the snare's
    // wires reach higher still.
    expect(energyBelow(synthesize('guitar', RATE), 0.5)).toBeLessThan(1000);
    const clap = energyBelow(synthesize('clap', RATE), 0.5);
    expect(clap).toBeGreaterThan(800);
    expect(clap).toBeLessThan(2500);
    expect(energyBelow(synthesize('snare', RATE), 0.9)).toBeGreaterThan(2000);
  });
});
