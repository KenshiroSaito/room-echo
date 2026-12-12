// The recorded room response (spec 10-room-echo 4.5, 5.8, 5.9): the calibration filter that
// turns a 2D recording into a usable impulse response, and the measures shown under the
// picture (decay curve, RT60). No DOM here.

import { fft, ifft, nextPowerOfTwo, workArray } from './analysis';
import { SAMPLE_RATE } from './grid';

/** Linear convolution of a and b, through the FFT. The result has a.length + b.length − 1. */
export function convolve(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const length = a.length + b.length - 1;
  const n = nextPowerOfTwo(length);
  const ar = workArray('convolve.ar', n);
  const ai = workArray('convolve.ai', n);
  const br = workArray('convolve.br', n);
  const bi = workArray('convolve.bi', n);
  for (let i = 0; i < a.length; i++) ar[i] = a[i];
  for (let i = 0; i < b.length; i++) br[i] = b[i];
  fft(ar, ai);
  fft(br, bi);
  for (let k = 0; k < n; k++) {
    const re = ar[k] * br[k] - ai[k] * bi[k];
    const im = ar[k] * bi[k] + ai[k] * br[k];
    ar[k] = re;
    ai[k] = im;
  }
  ifft(ar, ai);
  return new Float32Array(ar.subarray(0, length));
}

/** Raised-cosine step from 0 at `from` to 1 at `to` (or down from 1 to 0 when from > to). */
function smoothStep(x: number, from: number, to: number): number {
  const t = (x - from) / (to - from);
  // Most frequency bins lie outside the step: no cosine for them.
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

export interface CalibrationDesign {
  /** Response recorded in free field (the reference distance). */
  response: Float32Array;
  /** What that response should become: the recording pulse, delayed to the arrival time. */
  target: Float32Array;
  /** Taps kept before time 0 (the filter is slightly non-causal); the result is shifted back. */
  pre: number;
  /** Total taps of the filter. */
  taps: number;
  /** Below this the filter fades to 0 [Hz]: the recording is too short to say anything. */
  lowHz: number;
  /** The filter fades to 0 from bandHz to topHz: the pulse holds no energy up there. */
  bandHz: number;
  topHz: number;
  /** Regularisation, relative to the largest |R|²: keeps the division away from 0. */
  epsilon: number;
}

/**
 * The calibration filter of spec 5.8: C = T·R* / (|R|² + ε·max|R|²), where R is the
 * free-field response and T the target, faded out below `lowHz` and above `bandHz`. Returned
 * as FIR taps: `pre` taps before time 0, then the rest.
 */
export function designCalibration(design: CalibrationDesign): Float32Array {
  const { response, target, pre, taps, lowHz, bandHz, topHz, epsilon } = design;
  const n = nextPowerOfTwo(Math.max(response.length, target.length) * 2);
  const rr = new Float64Array(n);
  const ri = new Float64Array(n);
  const tr = new Float64Array(n);
  const ti = new Float64Array(n);
  rr.set(response);
  tr.set(target);
  fft(rr, ri);
  fft(tr, ti);
  let peak = 0;
  for (let k = 0; k <= n / 2; k++) peak = Math.max(peak, rr[k] * rr[k] + ri[k] * ri[k]);
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  for (let k = 0; k <= n / 2; k++) {
    const hz = (k * SAMPLE_RATE) / n;
    const weight = smoothStep(hz, lowHz / 2, lowHz) * smoothStep(hz, topHz, bandHz);
    const power = rr[k] * rr[k] + ri[k] * ri[k];
    const scale = weight / (power + epsilon * peak);
    // T · conj(R)
    cr[k] = (tr[k] * rr[k] + ti[k] * ri[k]) * scale;
    ci[k] = (ti[k] * rr[k] - tr[k] * ri[k]) * scale;
    if (k > 0 && k < n / 2) {
      cr[n - k] = cr[k];
      ci[n - k] = -ci[k];
    }
  }
  ifft(cr, ci);
  // Keep `pre` taps before 0 and the rest after; fade both ends over 32 taps.
  const fir = new Float32Array(taps);
  for (let j = 0; j < taps; j++) {
    const index = (j - pre + n) % n;
    const fadeIn = smoothStep(j, 0, 32);
    const fadeOut = smoothStep(j, taps - 1, taps - 33);
    fir[j] = cr[index] * fadeIn * fadeOut;
  }
  return fir;
}

/** Apply calibration taps (with `pre` taps before time 0) to a recording, keeping its timing. */
export function applyCalibration(recording: Float32Array, fir: Float32Array, pre: number) {
  const full = convolve(recording, fir);
  return full.slice(pre, pre + recording.length);
}

/**
 * Keep only the frequencies between lo and hi [Hz] (raised-cosine edges an octave/4 wide), by
 * multiplying in the frequency domain. Used to measure the decay of one band.
 */
export function bandPass(signal: Float32Array, loHz: number, hiHz: number): Float32Array {
  const n = nextPowerOfTwo(signal.length * 2);
  const re = workArray('bandPass.re', n);
  const im = workArray('bandPass.im', n);
  re.set(signal);
  fft(re, im);
  for (let k = 0; k <= n / 2; k++) {
    const hz = (k * SAMPLE_RATE) / n;
    const w = smoothStep(hz, loHz / 1.19, loHz) * smoothStep(hz, hiHz * 1.19, hiHz);
    re[k] *= w;
    im[k] *= w;
    if (k > 0 && k < n / 2) {
      re[n - k] = re[k];
      im[n - k] = -im[k];
    }
  }
  ifft(re, im);
  return new Float32Array(re.subarray(0, signal.length));
}

/**
 * The decay curve of spec 4.5: the energy remaining after each moment (Schroeder's backward
 * integration), in dB relative to the total. Both ears are summed.
 */
export function decayCurve(channels: readonly Float32Array[]): Float32Array {
  const length = Math.max(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  let remaining = 0;
  const energy = new Float64Array(length);
  for (let i = length - 1; i >= 0; i--) {
    for (const c of channels) remaining += i < c.length ? c[i] * c[i] : 0;
    energy[i] = remaining;
  }
  const total = energy[0] || 1;
  for (let i = 0; i < length; i++) out[i] = 10 * Math.log10(Math.max(energy[i] / total, 1e-12));
  return out;
}

export interface DecayFit {
  /** Seconds for the energy to fall by 60 dB, from the slope between −5 and −25 dB. */
  rt60: number;
  /** Steps where the curve crosses −5 and −25 dB. */
  from: number;
  to: number;
}

/**
 * RT60 from a decay curve (spec 4.5): the least-squares slope of the curve between −5 dB and
 * −25 dB, extended to 60 dB. Null when the curve does not reach −25 dB.
 */
export function fitRt60(curveDb: Float32Array, sampleRate = SAMPLE_RATE): DecayFit | null {
  let from = -1;
  let to = -1;
  for (let i = 0; i < curveDb.length; i++) {
    if (from < 0 && curveDb[i] <= -5) from = i;
    if (curveDb[i] <= -25) {
      to = i;
      break;
    }
  }
  if (from < 0 || to <= from) return null;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const n = to - from + 1;
  for (let i = from; i <= to; i++) {
    const x = i / sampleRate;
    const y = curveDb[i];
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  if (!(slope < 0)) return null;
  return { rt60: -60 / slope, from, to };
}

/** Decay time of one band [s]: RT60 of the band-passed response. */
export function bandDecay(
  channels: readonly Float32Array[],
  loHz: number,
  hiHz: number,
): number | null {
  const filtered = channels.map((c) => bandPass(c, loHz, hiHz));
  return fitRt60(decayCurve(filtered))?.rt60 ?? null;
}
