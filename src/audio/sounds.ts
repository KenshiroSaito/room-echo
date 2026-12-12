// The source sounds played into the room (spec 10-room-echo 5.9). The clap, the snare and the
// guitar are synthesized here, from seeded random numbers, so they are the same every time and
// carry no third-party rights. The spoken phrase is a CC0 recording (THIRD_PARTY.md), and
// "Your mic" is the visitor's own 3-second recording.

import { createRng } from '../sim/rng';

export type SoundId = 'clap' | 'snare' | 'voice' | 'guitar' | 'mic';

/** Bundled recording of the spoken phrase, served from public/. */
export const VOICE_URL = '/sounds/voice-this-is-a-test-sentence.wav';

/** Length of a microphone recording [s] (spec 5.9). */
export const MIC_SECONDS = 3;

/** A two-pole resonant band-pass (RBJ cookbook, constant 0 dB peak gain), run in place. */
function bandPassInPlace(x: Float32Array, centreHz: number, q: number, sampleRate: number) {
  const w = (2 * Math.PI * centreHz) / sampleRate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/** One-pole high-pass, run in place. */
function highPassInPlace(x: Float32Array, cutoffHz: number, sampleRate: number) {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const a = rc / (rc + 1 / sampleRate);
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < x.length; i++) {
    const y = a * (prevY + x[i] - prevX);
    prevX = x[i];
    prevY = y;
    x[i] = y;
  }
}

function normalize(x: Float32Array, peak: number): Float32Array {
  let max = 0;
  for (const v of x) max = Math.max(max, Math.abs(v));
  if (max > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / max;
  return x;
}

/**
 * A hand clap: four bursts of band-passed noise within 25 ms (the hands meet unevenly), then a
 * short tail.
 */
export function synthesizeClap(sampleRate: number, seed = 11): Float32Array {
  const rng = createRng(seed);
  const n = Math.round(0.25 * sampleRate);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = rng() * 2 - 1;
  bandPassInPlace(x, 1400, 0.9, sampleRate);
  const bursts = [0, 0.007, 0.014, 0.022];
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let envelope = 0;
    for (const start of bursts) {
      if (t >= start) envelope = Math.max(envelope, Math.exp(-(t - start) / 0.003));
    }
    const last = bursts[bursts.length - 1];
    if (t >= last) envelope = Math.max(envelope, 0.35 * Math.exp(-(t - last) / 0.035));
    x[i] *= envelope;
  }
  return normalize(x, 0.9);
}

/** A snare drum: a falling two-tone body and a longer burst of bright noise (the wires). */
export function synthesizeSnare(sampleRate: number, seed = 23): Float32Array {
  const rng = createRng(seed);
  const n = Math.round(0.45 * sampleRate);
  const noise = new Float32Array(n);
  for (let i = 0; i < n; i++) noise[i] = rng() * 2 - 1;
  highPassInPlace(noise, 1800, sampleRate);
  const x = new Float32Array(n);
  let phaseA = 0;
  let phaseB = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const drop = 1 + 0.4 * Math.exp(-t / 0.015);
    phaseA += (2 * Math.PI * 185 * drop) / sampleRate;
    phaseB += (2 * Math.PI * 330 * drop) / sampleRate;
    const body = (0.6 * Math.sin(phaseA) + 0.35 * Math.sin(phaseB)) * Math.exp(-t / 0.07);
    const wires = 0.9 * noise[i] * Math.exp(-t / 0.12);
    const attack = Math.min(1, t / 0.0008);
    x[i] = attack * (body + wires);
  }
  return normalize(x, 0.9);
}

/**
 * A guitar: an E major chord strummed downwards, each string a Karplus–Strong plucked string
 * (a burst of noise circulating in a delay line with a gentle low-pass).
 */
export function synthesizeGuitar(sampleRate: number, seed = 37): Float32Array {
  const rng = createRng(seed);
  const strings = [82.41, 123.47, 164.81, 207.65, 246.94, 329.63];
  const n = Math.round(2.6 * sampleRate);
  const x = new Float32Array(n);
  strings.forEach((hz, s) => {
    const start = Math.round((0.018 * s + 0.002 * rng()) * sampleRate);
    const period = sampleRate / hz;
    const length = Math.floor(period);
    const fraction = period - length;
    const line = new Float32Array(length + 1);
    for (let i = 0; i < line.length; i++) line[i] = rng() * 2 - 1;
    // Soften the pluck: one pass of averaging over the initial noise.
    for (let i = 1; i < line.length; i++) line[i] = 0.5 * (line[i] + line[i - 1]);
    const gain = 0.55 - 0.05 * s;
    let index = 0;
    let previous = 0;
    for (let i = start; i < n; i++) {
      const current = line[index];
      const next = line[(index + 1) % line.length];
      // Fractional delay by linear interpolation keeps each string in tune.
      const out = current + fraction * (next - current);
      const filtered = 0.996 * (0.5 * (out + previous));
      previous = out;
      line[index] = filtered;
      index = (index + 1) % line.length;
      x[i] += gain * out;
    }
  });
  // Fade out the last 0.3 s.
  const fade = Math.round(0.3 * sampleRate);
  for (let i = n - fade; i < n; i++) x[i] *= (n - i) / fade;
  return normalize(x, 0.9);
}

/** The synthesized sounds by id. The voice and the microphone come from recordings. */
export function synthesize(id: 'clap' | 'snare' | 'guitar', sampleRate: number): Float32Array {
  if (id === 'clap') return synthesizeClap(sampleRate);
  if (id === 'snare') return synthesizeSnare(sampleRate);
  return synthesizeGuitar(sampleRate);
}
