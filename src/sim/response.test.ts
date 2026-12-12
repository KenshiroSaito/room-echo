import { describe, expect, it } from 'vitest';
import { fft } from './analysis';
import { DEFAULT_ABSORBER, buildCoefficients, createGrid } from './geometry';
import { DX, SAMPLE_RATE } from './grid';
import { decayCurve, fitRt60 } from './ir';
import { ReferenceSim } from './reference';
import { recordingPulse } from './recording';
import { analyseRecording, listeningResponse } from './response';
import { createRng } from './rng';
import type { Point } from './sim';

function magnitudeDb(signal: Float32Array, n = 16384): Float64Array {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal.subarray(0, n));
  fft(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = 20 * Math.log10(Math.hypot(re[k], im[k]));
  return out;
}

describe('decay', () => {
  it('finds the RT60 of an exponential decay', () => {
    const rng = createRng(3);
    const rt60 = 0.8;
    const n = SAMPLE_RATE * 2;
    const ir = new Float32Array(n);
    for (let i = 0; i < n; i++)
      ir[i] = (rng() - 0.5) * Math.exp((-6.91 * i) / (rt60 * SAMPLE_RATE));
    const fit = fitRt60(decayCurve([ir]));
    expect(fit).not.toBeNull();
    expect(Math.abs(fit!.rt60 - rt60) / rt60).toBeLessThan(0.05);
  });
});

describe('listening response in free field', async () => {
  // One run: the left ear 1 m from the source, the right ear 2 m.
  const nx = 340;
  const ny = 300;
  const source: Point = { x: 80, y: 150 };
  const cells = (m: number) => Math.round(m / DX);
  const sim = new ReferenceSim({
    nx,
    ny,
    coeff: buildCoefficients(createGrid(nx, ny), { absorber: DEFAULT_ABSORBER }),
    absorber: DEFAULT_ABSORBER,
    source,
    probes: [
      { x: source.x + cells(1), y: source.y },
      { x: source.x + cells(2), y: source.y },
    ],
    recordCapacity: 4096,
  });
  await sim.run(4096, recordingPulse());
  const response = analyseRecording(await sim.readRecording(), {
    distances: [cells(1) * DX, cells(2) * DX],
  });

  it('gives the direct sound the 2D distance law in the synthesized band', () => {
    expect(response.directLevel[0]).toBeCloseTo(1, 1);
    expect(response.directLevel[1]).toBeCloseTo(Math.SQRT1_2, 1);
  });

  it('joins the computed and the synthesized band without a step at 3.5 kHz', () => {
    const ear = listeningResponse(response.computed[0], response.synthesized[0], true);
    const db = magnitudeDb(ear);
    const bin = (hz: number) => Math.round((hz * 16384) / SAMPLE_RATE);
    const band: number[] = [];
    for (let k = bin(100); k <= bin(10000); k++) band.push(db[k]);
    const mean = band.reduce((a, b) => a + b, 0) / band.length;
    expect(Math.max(...band.map((d) => Math.abs(d - mean)))).toBeLessThan(1.5);
  });

  it('leaves the band above 4 kHz empty when the fill-in is off', () => {
    const ear = listeningResponse(response.computed[0], response.synthesized[0], false);
    const db = magnitudeDb(ear);
    const bin = (hz: number) => Math.round((hz * 16384) / SAMPLE_RATE);
    expect(db[bin(8000)]).toBeLessThan(db[bin(1000)] - 40);
  });
});
