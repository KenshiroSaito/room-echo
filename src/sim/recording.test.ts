import { describe, expect, it } from 'vitest';
import { fft } from './analysis';
import { DEFAULT_ABSORBER, buildCoefficients, createGrid } from './geometry';
import { DX } from './grid';
import { ReferenceSim } from './reference';
import { CALIBRATION_TAPS, calibrationFilter, correctRecording, recordingPulse } from './recording';
import type { Point } from './sim';

/** |X(f)| on 16384 bins. */
function magnitude(signal: Float32Array): Float64Array {
  const n = 16384;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal.subarray(0, n));
  fft(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

describe('recording', () => {
  it('records again from the start when asked, at moved probes', async () => {
    const n = 40;
    const grid = createGrid(n, n);
    const sim = new ReferenceSim({
      nx: n,
      ny: n,
      coeff: buildCoefficients(grid),
      absorber: DEFAULT_ABSORBER,
      source: { x: 20, y: 20 },
      probes: [
        { x: 10, y: 10 },
        { x: 11, y: 10 },
      ],
      recordCapacity: 50,
    });
    await sim.run(30, recordingPulse());
    sim.startRecording();
    sim.setProbes([
      { x: 25, y: 20 },
      { x: 15, y: 20 },
    ]);
    await sim.run(10);
    expect(sim.recordedSteps).toBe(10);
    const [left, right] = await sim.readRecording();
    expect(left).toHaveLength(10);
    const field = sim.field;
    expect(left[9]).toBe(field[20 * n + 25]);
    expect(right[9]).toBe(field[20 * n + 15]);
    const [tail] = await sim.readRecording(7);
    expect(Array.from(tail)).toEqual(Array.from(left.subarray(7)));
  });

  it('decodes the calibration filter', () => {
    const fir = calibrationFilter();
    expect(fir).toHaveLength(CALIBRATION_TAPS);
    expect(fir.every(Number.isFinite)).toBe(true);
  });

  // M2 criterion 1: after calibration, the free-field response at 0.5 m, 1 m and 2 m is flat
  // within ±3 dB over 200 Hz–4 kHz. Measured: ±0.08 dB on axis (scripts/calibrate.ts).
  it('flattens the free-field response at 0.5 m, 1 m and 2 m', async () => {
    const nx = 340;
    const ny = 300;
    const source: Point = { x: 80, y: 150 };
    const cells = (m: number) => Math.round(m / DX);
    const run = async (probes: [Point, Point]) => {
      const sim = new ReferenceSim({
        nx,
        ny,
        coeff: buildCoefficients(createGrid(nx, ny), { absorber: DEFAULT_ABSORBER }),
        absorber: DEFAULT_ABSORBER,
        source,
        probes,
        recordCapacity: 8192,
      });
      await sim.run(8192, recordingPulse());
      return correctRecording(await sim.readRecording());
    };
    const at = (m: number): Point => ({ x: source.x + cells(m), y: source.y });
    const [half, two] = await run([at(0.5), at(2)]);
    const [one] = await run([at(1), at(1)]);
    const pulse = magnitude(recordingPulse());
    const bin = (hz: number) => Math.round((hz * 16384) / 48000);
    for (const response of [half, one, two]) {
      const m = magnitude(response);
      const db: number[] = [];
      for (let k = bin(200); k <= bin(4000); k++) db.push(20 * Math.log10(m[k] / pulse[k]));
      const mean = db.reduce((a, b) => a + b, 0) / db.length;
      expect(Math.max(...db.map((d) => Math.abs(d - mean)))).toBeLessThan(3);
    }
  });
});
