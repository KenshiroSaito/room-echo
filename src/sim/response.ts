// From a raw recording to what is heard and shown (spec 10-room-echo 4.5, 5.8, 5.9): the
// corrected response, its decay curve and RT60, and the impulse responses the listening uses.
// No DOM here.
//
// Listening splits sound at 3.5 kHz (spec 5.9). Below, the computed response is used; above,
// where the grid cannot follow, a synthesized one: the direct sound plus decaying noise. The
// split is done on the impulse responses rather than on the sound: each ear's response is
// lowpass(computed) + highpass(synthesized), with complementary crossover weights, so a single
// convolution gives the same result as two bands convolved separately and summed.

import { fft, ifft, nextPowerOfTwo, workArray } from './analysis';
import { SAMPLE_RATE } from './grid';
import { bandPass, decayCurve, fitRt60 } from './ir';
import { correctRecording, recordingPulse } from './recording';
import { createRng } from './rng';

/** Crossover between the computed and the synthesized band [Hz] (spec 5.9). */
export const CROSSOVER_HZ = 3500;
/** Width of the crossover: the weights go from 1 to 0 over this ratio around it. */
const CROSSOVER_RATIO = 1.25;
/** The band whose decay sets the synthesized band's decay (spec 5.9) [Hz]. */
export const HIGH_BAND_HZ: [number, number] = [2000, 4000];
/** The synthesized band decays this much faster than the 2–4 kHz band (spec 5.9). */
export const HIGH_DECAY_FACTOR = 0.8;
/** Samples on either side of the direct sound's peak counted as direct sound (1 ms). */
const DIRECT_WINDOW = 48;
/** Where the recording pulse peaks: the middle of its 129 taps. */
export const PULSE_CENTRE = 64;

export interface ResponseGeometry {
  /** Distance from the source to each ear [m]. */
  distances: [number, number];
}

export interface RoomResponse {
  /** The corrected response of each ear (left, right), up to 4 kHz. */
  computed: [Float32Array, Float32Array];
  /** The decay curve of both ears together [dB]. */
  decayDb: Float32Array;
  /** RT60 [s], from the decay curve between −5 and −25 dB; null if it never got there. */
  rt60: number | null;
  /** Decay time of the 2–4 kHz band [s]. */
  highBandDecay: number | null;
  /** Level of the direct sound at each ear in 2–4 kHz, relative to 1 m in free field. */
  directLevel: [number, number];
  /** The synthesized band of each ear (direct sound and decaying noise), full band. */
  synthesized: [Float32Array, Float32Array];
}

/** Samples from the start of the recording to the direct sound's peak at `meters`. */
export function directIndex(meters: number): number {
  return PULSE_CENTRE + (meters / 343) * SAMPLE_RATE;
}

function energy(signal: Float32Array, from = 0, to = signal.length): number {
  let sum = 0;
  for (let i = Math.max(0, from); i < Math.min(signal.length, to); i++)
    sum += signal[i] * signal[i];
  return sum;
}

/** Energy of the recording pulse in the 2–4 kHz band: the free-field direct sound at 1 m. */
let pulseBandEnergy: number | null = null;

/** Corrected response, measures and the synthesized band, from a raw two-ear recording. */
export function analyseRecording(
  raw: readonly Float32Array[],
  geometry: ResponseGeometry,
  seed = 1,
): RoomResponse {
  const computed = correctRecording(raw) as [Float32Array, Float32Array];
  const decayDb = decayCurve(computed);
  const rt60 = fitRt60(decayDb)?.rt60 ?? null;
  const band = computed.map((c) => bandPass(c, HIGH_BAND_HZ[0], HIGH_BAND_HZ[1]));
  const highBandDecay = fitRt60(decayCurve(band))?.rt60 ?? null;

  // The free-field reference: 1 m away the corrected response is the pulse itself.
  pulseBandEnergy ??= energy(bandPass(recordingPulse(), HIGH_BAND_HZ[0], HIGH_BAND_HZ[1]));
  const pulseBand = pulseBandEnergy;
  const rng = createRng(seed);
  // Gaussian noise by Box–Muller, two values per logarithm.
  let spare: number | null = null;
  const gaussian = () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(Math.max(rng(), 1e-12)));
    const angle = 2 * Math.PI * rng();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
  const directLevel: [number, number] = [0, 0];
  const synthesized: [Float32Array, Float32Array] = [
    new Float32Array(computed[0].length),
    new Float32Array(computed[1].length),
  ];
  const decay = highBandDecay ? highBandDecay * HIGH_DECAY_FACTOR : null;
  for (let ear = 0; ear < 2; ear++) {
    const peak = Math.round(directIndex(geometry.distances[ear]));
    const direct = energy(band[ear], peak - DIRECT_WINDOW, peak + DIRECT_WINDOW + 1);
    const late = energy(band[ear], peak + DIRECT_WINDOW + 1);
    // Amplitude of a unit impulse that carries the measured direct energy in this band.
    directLevel[ear] = Math.sqrt(direct / pulseBand);
    const out = synthesized[ear];
    if (peak < out.length) out[peak] = directLevel[ear];
    if (!decay || late === 0) continue;
    // Noise that starts after the direct sound at the level the computed band reverberates
    // with, decaying at 0.8 times its rate.
    const start = peak + DIRECT_WINDOW + 1;
    const ratePerSample = 6.91 / (decay * SAMPLE_RATE);
    const measuredRate = 6.91 / ((highBandDecay ?? decay) * SAMPLE_RATE);
    // Initial amplitude such that noise decaying at the measured rate, a, holds the measured
    // late energy: Σ initial²·e^(−2a·i) = initial² / (1 − e^(−2a)). White noise and a unit
    // impulse put the same share of their energy into 2–4 kHz, so totals compare directly.
    const initial = Math.sqrt((late / pulseBand) * (1 - Math.exp(-2 * measuredRate)));
    // The envelope falls by the same factor every sample.
    const factor = Math.exp(-ratePerSample);
    let envelope = initial;
    for (let i = start; i < out.length; i++) {
      out[i] += envelope * gaussian();
      envelope *= factor;
    }
  }
  return { computed, decayDb, rt60, highBandDecay, directLevel, synthesized };
}

/** Complementary crossover weights at frequency f: low + high = 1. */
function lowWeight(hz: number): number {
  const lo = CROSSOVER_HZ / CROSSOVER_RATIO;
  const hi = CROSSOVER_HZ * CROSSOVER_RATIO;
  const t = (hz - lo) / (hi - lo);
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  return 0.5 + 0.5 * Math.cos(Math.PI * t);
}

/**
 * The impulse response one ear hears: the computed response below 3.5 kHz plus, if
 * `fillHigh`, the synthesized one above it (spec 5.9).
 */
export function listeningResponse(
  computed: Float32Array,
  synthesized: Float32Array,
  fillHigh: boolean,
): Float32Array {
  const length = computed.length;
  const n = nextPowerOfTwo(length * 2);
  const cr = workArray('listening.cr', n);
  const ci = workArray('listening.ci', n);
  const sr = workArray('listening.sr', n);
  const si = workArray('listening.si', n);
  cr.set(computed);
  if (fillHigh) sr.set(synthesized);
  fft(cr, ci);
  fft(sr, si);
  for (let k = 0; k <= n / 2; k++) {
    const w = lowWeight((k * SAMPLE_RATE) / n);
    cr[k] = cr[k] * w + sr[k] * (1 - w);
    ci[k] = ci[k] * w + si[k] * (1 - w);
    if (k > 0 && k < n / 2) {
      cr[n - k] = cr[k];
      ci[n - k] = -ci[k];
    }
  }
  ifft(cr, ci);
  return new Float32Array(cr.subarray(0, length));
}
