// Free-field calibration of the recorded response (spec 10-room-echo 5.8), and the check of
// M2 criterion 1: after calibration, the frequency response at 0.5 m, 1 m and 2 m stays within
// ±3 dB over 200 Hz–4 kHz.
//
//   pnpm tsx scripts/calibrate.ts           measure and print
//   pnpm tsx scripts/calibrate.ts --write   also write src/sim/calibration.ts
//
// The CPU reference is used: it agrees with the GPU solver to about 1e-6 (M0 criterion 4).

import { writeFileSync } from 'node:fs';
import { fft, nextPowerOfTwo } from '../src/sim/analysis';
import { DEFAULT_ABSORBER, buildCoefficients, createGrid } from '../src/sim/geometry';
import { DX, SAMPLE_RATE, SPEED_OF_SOUND } from '../src/sim/grid';
import { applyCalibration, designCalibration } from '../src/sim/ir';
import { ReferenceSim } from '../src/sim/reference';
import type { Point } from '../src/sim/sim';
import { windowedSinc } from '../src/sim/sources';
import {
  CALIBRATION_BAND_HZ,
  CALIBRATION_EPSILON,
  CALIBRATION_LOW_HZ,
  CALIBRATION_PRE,
  CALIBRATION_TAPS,
  CALIBRATION_TOP_HZ,
  RECORDING_PULSE_CUTOFF_HZ,
} from '../src/sim/recording';

const STEPS = 8192;
const NX = 340;
const NY = 300;
const SOURCE: Point = { x: 80, y: 150 };

function record(probes: [Point, Point], pulse: Float32Array): [Float32Array, Float32Array] {
  const grid = createGrid(NX, NY);
  const sim = new ReferenceSim({
    nx: NX,
    ny: NY,
    coeff: buildCoefficients(grid, { absorber: DEFAULT_ABSORBER }),
    absorber: DEFAULT_ABSORBER,
    source: SOURCE,
    probes,
    recordCapacity: STEPS,
  });
  for (let i = 0; i < STEPS; i++) sim.step(i < pulse.length ? pulse[i] : 0);
  const rec = (sim as unknown as { recording: [Float32Array, Float32Array] }).recording;
  return [rec[0], rec[1]];
}

/** The pulse delayed by `delay` steps (fractional), through a phase shift. */
function delayed(signal: Float32Array, delay: number, length: number): Float32Array {
  const n = nextPowerOfTwo(length * 2);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal);
  fft(re, im);
  for (let k = 0; k < n; k++) {
    const f = k <= n / 2 ? k / n : (k - n) / n;
    const angle = -2 * Math.PI * f * delay;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const r = re[k] * c - im[k] * s;
    const i = re[k] * s + im[k] * c;
    re[k] = r;
    im[k] = i;
  }
  // Inverse through the forward FFT of the conjugate.
  for (let k = 0; k < n; k++) im[k] = -im[k];
  fft(re, im);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = re[i] / n;
  return out;
}

/** |X(f)| of a signal on a fine grid of bins. */
function magnitude(signal: Float32Array, n: number): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal.subarray(0, Math.min(signal.length, n)));
  fft(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

const pulse = windowedSinc(RECORDING_PULSE_CUTOFF_HZ);
const cells = (m: number) => Math.round(m / DX);
const probe = (dx: number, dy = 0): Point => ({ x: SOURCE.x + dx, y: SOURCE.y + dy });
const [at1, at2] = record([probe(cells(1)), probe(cells(2))], pulse);
const diagonal = Math.round(cells(1) / Math.SQRT2);
const [atHalf, atDiagonal] = record([probe(cells(0.5)), probe(diagonal, diagonal)], pulse);

const distance = (dx: number, dy = 0) => Math.hypot(dx, dy) * DX;
const stepsTo = (meters: number) => (meters / SPEED_OF_SOUND) * SAMPLE_RATE;
const target = delayed(pulse, stepsTo(distance(cells(1))), STEPS);
const fir = designCalibration({
  response: at1,
  target,
  pre: CALIBRATION_PRE,
  taps: CALIBRATION_TAPS,
  lowHz: CALIBRATION_LOW_HZ,
  bandHz: CALIBRATION_BAND_HZ,
  topHz: CALIBRATION_TOP_HZ,
  epsilon: CALIBRATION_EPSILON,
});

const n = 16384;
const pulseMagnitude = magnitude(pulse, n);
const binOf = (hz: number) => Math.round((hz * n) / SAMPLE_RATE);
console.log('Frequency response after calibration, 200 Hz–4 kHz (|corrected| / |pulse|)');
console.log('distance            mean level      min      max    spread (dB, about the mean)');
const results: { label: string; spread: number }[] = [];
for (const [label, rec, meters] of [
  ['0.5 m on axis', atHalf, distance(cells(0.5))],
  ['1 m on axis', at1, distance(cells(1))],
  ['2 m on axis', at2, distance(cells(2))],
  ['1 m at 45°', atDiagonal, distance(diagonal, diagonal)],
] as const) {
  const corrected = applyCalibration(rec, fir, CALIBRATION_PRE);
  const m = magnitude(corrected, n);
  const db: number[] = [];
  for (let k = binOf(200); k <= binOf(4000); k++)
    db.push(20 * Math.log10(m[k] / pulseMagnitude[k]));
  const mean = db.reduce((a, b) => a + b, 0) / db.length;
  const min = Math.min(...db) - mean;
  const max = Math.max(...db) - mean;
  const expected = 20 * Math.log10(Math.sqrt(1 / meters));
  results.push({ label, spread: Math.max(-min, max) });
  console.log(
    `${label.padEnd(16)} ${mean.toFixed(2).padStart(7)} dB (2D law ${expected.toFixed(2)})  ${min.toFixed(2).padStart(6)}  ${max.toFixed(2).padStart(6)}`,
  );
}
const worst = Math.max(...results.map((r) => r.spread));
console.log(`worst deviation from flat: ±${worst.toFixed(2)} dB (limit ±3 dB)`);

if (process.argv.includes('--write')) {
  const bytes = Buffer.from(fir.buffer, fir.byteOffset, fir.byteLength).toString('base64');
  writeFileSync(
    'src/sim/calibration.ts',
    `// Generated by scripts/calibrate.ts (spec 10-room-echo 5.8). Do not edit by hand; redo the
// calibration if the grid spacing or the recording pulse changes.
//
// The filter turns a response recorded in free field 1 m from the source back into the
// recording pulse, delayed to its arrival time. ${CALIBRATION_TAPS} taps, ${CALIBRATION_PRE} of them before time 0,
// as little-endian 32-bit floats in base64.

export const CALIBRATION_FILTER_BASE64 =
  '${bytes}';
`,
  );
  console.log('wrote src/sim/calibration.ts');
}
