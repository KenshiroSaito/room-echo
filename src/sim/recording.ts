// Recording the room's response (spec 10-room-echo 5.6–5.8): the pulse, the length, and the
// settings of the calibration filter. No DOM here.

import { CALIBRATION_FILTER_BASE64 } from './calibration';
import { SAMPLE_RATE } from './grid';
import { applyCalibration } from './ir';
import { windowedSinc } from './sources';

/** The recording pulse: a windowed sinc band-limited at 4 kHz, 129 taps (spec 5.6). */
export const RECORDING_PULSE_CUTOFF_HZ = 4000;
export const recordingPulse = (): Float32Array => windowedSinc(RECORDING_PULSE_CUTOFF_HZ);

/** Recording lengths (spec 5.7) [steps]. */
export const RECORDING_DEFAULT_STEPS = SAMPLE_RATE;
export const RECORDING_MAX_STEPS = 2 * SAMPLE_RATE;
/**
 * Recording stops once the energy has fallen this far below its maximum [dB]. The energy is
 * that of the recording's first difference: the raw 2D recording carries a slow low tail that
 * reaches −60 dB about twice as late as the corrected response does, while the difference
 * reaches it at the same time as the corrected response (docs/measurements.md, M2).
 */
export const RECORDING_STOP_DB = -60;
/** The last part of a recording is faded out before calibration [samples] (50 ms). */
export const RECORDING_FADE = 2400;

/** Calibration filter settings (spec 5.8; scripts/calibrate.ts). */
export const CALIBRATION_TAPS = 4096;
export const CALIBRATION_PRE = 256;
export const CALIBRATION_LOW_HZ = 20;
export const CALIBRATION_BAND_HZ = 4000;
export const CALIBRATION_TOP_HZ = 4600;
export const CALIBRATION_EPSILON = 1e-6;

/** The calibration filter of spec 5.8, decoded once from src/sim/calibration.ts. */
let filter: Float32Array | null = null;
export function calibrationFilter(): Float32Array {
  if (!filter) {
    const binary = atob(CALIBRATION_FILTER_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    filter = new Float32Array(bytes.buffer);
  }
  return filter;
}

/**
 * A raw recording made with the recording pulse, turned into the room's impulse response: the
 * 2D tail and the timbre of the source footprint removed (spec 5.8). A free-field recording
 * 1 m from the source becomes the recording pulse itself, so convolving a sound with the result
 * plays it at the level it would have 1 m away in free field.
 */
export function correctRecording(raw: readonly Float32Array[]): Float32Array[] {
  const fir = calibrationFilter();
  return raw.map((channel) => {
    // Recording stops while the slow 2D tail still has some level; a hard cut would pass
    // through the filter as a click, so the end is faded out first.
    const faded = channel.slice();
    const fade = Math.min(RECORDING_FADE, faded.length);
    for (let i = 0; i < fade; i++) {
      faded[faded.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    }
    return applyCalibration(faded, fir, CALIBRATION_PRE);
  });
}
