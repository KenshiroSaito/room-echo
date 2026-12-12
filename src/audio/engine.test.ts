import { describe, expect, it } from 'vitest';
import { limiterCurve } from './engine';

describe('limiter curve', () => {
  const curve = limiterCurve();
  // The curve maps inputs −2 … 2 (scaled into −1 … 1) onto outputs.
  const at = (input: number) => {
    const x = input / 2;
    const index = Math.round(((x + 1) / 2) * (curve.length - 1));
    return curve[index];
  };

  it('passes everything below 0.9 unchanged', () => {
    for (const v of [-0.85, -0.5, 0, 0.3, 0.89]) expect(at(v)).toBeCloseTo(v, 3);
  });

  it('never reaches past full scale, and keeps rising', () => {
    for (let i = 1; i < curve.length; i++) {
      expect(Math.abs(curve[i])).toBeLessThanOrEqual(1);
      expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
    expect(at(2)).toBeGreaterThan(0.99);
  });
});
