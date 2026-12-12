// Listening (spec 10-room-echo 4.7, 5.9). One source sound feeds three paths at once: "Dry"
// (the sound as heard 1 m away in free field), "This room" and "Snapshot" (the sound convolved
// with a recorded response). Switching between them only moves the paths' gains, so the sound
// never stops. A limiter sits just before the output.
//
// The graph works on any BaseAudioContext, so the tests render it with OfflineAudioContext.

export type ListenMode = 'dry' | 'room' | 'snapshot';

/** Sample rate of the listening (spec 5.9): the simulation's own rate. */
export const AUDIO_SAMPLE_RATE = 48000;
/** Time constant of the crossfade between modes [s]. */
const CROSSFADE_SECONDS = 0.015;
/** Silence after the sound before it repeats, so each repetition's reverb dies away [s]. */
export const REPEAT_GAP_SECONDS = 1.5;
/** Level of every source sound's peak before the room. */
const SOURCE_PEAK = 0.5;

/**
 * The limiter (spec 5.9): a DynamicsCompressorNode, then a waveshaper that passes everything
 * below 0.9 unchanged and bends what is left smoothly towards 1.0. The compressor alone let
 * peaks of up to 1.03 through in a tiled room (docs/measurements.md, M2); the shaper makes
 * full scale a hard ceiling.
 */
export const LIMITER = { threshold: -6, knee: 0, ratio: 20, attack: 0.002, release: 0.15 };
/** Below this the shaper is exact; above it, it bends towards 1. */
const SHAPER_KNEE = 0.9;
/** The shaper's curve covers inputs up to this level (its input is scaled down by it). */
const SHAPER_RANGE = 2;

/** The waveshaper's curve: y = x up to the knee, then x saturating smoothly at 1. */
export function limiterCurve(points = 4097): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    const a = Math.abs(x) * SHAPER_RANGE;
    const y =
      a <= SHAPER_KNEE
        ? a
        : SHAPER_KNEE + (1 - SHAPER_KNEE) * Math.tanh((a - SHAPER_KNEE) / (1 - SHAPER_KNEE));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

export class ListeningGraph {
  readonly context: BaseAudioContext;
  private readonly input: GainNode;
  private readonly gains: Record<ListenMode, GainNode>;
  private readonly roomConvolver: ConvolverNode;
  private readonly snapshotConvolver: ConvolverNode;
  private readonly limiter: DynamicsCompressorNode;
  private source: AudioBufferSourceNode | null = null;
  private mode: ListenMode = 'room';
  /** When the current sound started, in context time; null when nothing plays. */
  startedAt: number | null = null;
  /** Length of one repetition of the current sound [s]. */
  period = 0;

  /** `limiter: false` leaves the limiter out; only the tests do, to show what it catches. */
  constructor(context: BaseAudioContext, options: { limiter?: boolean } = {}) {
    this.context = context;
    this.input = context.createGain();
    this.roomConvolver = context.createConvolver();
    this.roomConvolver.normalize = false;
    this.snapshotConvolver = context.createConvolver();
    this.snapshotConvolver.normalize = false;
    const mix = context.createGain();
    this.limiter = context.createDynamicsCompressor();
    this.limiter.threshold.value = LIMITER.threshold;
    this.limiter.knee.value = LIMITER.knee;
    this.limiter.ratio.value = LIMITER.ratio;
    this.limiter.attack.value = LIMITER.attack;
    this.limiter.release.value = LIMITER.release;

    this.gains = {
      dry: context.createGain(),
      room: context.createGain(),
      snapshot: context.createGain(),
    };
    this.input.connect(this.gains.dry);
    this.input.connect(this.roomConvolver).connect(this.gains.room);
    this.input.connect(this.snapshotConvolver).connect(this.gains.snapshot);
    for (const gain of Object.values(this.gains)) gain.connect(mix);
    if (options.limiter === false) {
      mix.connect(context.destination);
    } else {
      // The shaper maps its input range −1 … 1 onto the curve, so the signal goes in scaled
      // down by SHAPER_RANGE; the curve scales it back.
      const into = context.createGain();
      into.gain.value = 1 / SHAPER_RANGE;
      const shaper = context.createWaveShaper();
      shaper.curve = limiterCurve();
      shaper.oversample = '4x';
      mix.connect(this.limiter).connect(into).connect(shaper).connect(context.destination);
    }
    this.applyMode(0, context.currentTime);
  }

  private stereo(left: Float32Array, right: Float32Array): AudioBuffer {
    const buffer = this.context.createBuffer(2, left.length, this.context.sampleRate);
    buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
    return buffer;
  }

  /** The response "This room" is heard through, one per ear. */
  setRoomResponse(left: Float32Array, right: Float32Array): void {
    this.roomConvolver.buffer = this.stereo(left, right);
  }

  /** The response "Snapshot" is heard through, or null to silence that path. */
  setSnapshotResponse(response: [Float32Array, Float32Array] | null): void {
    this.snapshotConvolver.buffer = response ? this.stereo(response[0], response[1]) : null;
  }

  private applyMode(timeConstant: number, when: number): void {
    for (const [mode, gain] of Object.entries(this.gains) as [ListenMode, GainNode][]) {
      const target = mode === this.mode ? 1 : 0;
      gain.gain.cancelScheduledValues(when);
      if (timeConstant > 0) gain.gain.setTargetAtTime(target, when, timeConstant);
      else gain.gain.setValueAtTime(target, when);
    }
  }

  /**
   * Switch what is heard, without stopping the sound (spec 4.7): the three paths keep running
   * and only their gains cross over, now or at context time `when`.
   */
  setMode(mode: ListenMode, when = this.context.currentTime): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyMode(CROSSFADE_SECONDS, when);
  }

  getMode(): ListenMode {
    return this.mode;
  }

  /**
   * A source sound as a playable buffer: scaled to a common peak and, for repeating, followed
   * by silence for the reverb to die away.
   */
  prepare(samples: Float32Array, repeat: boolean): AudioBuffer {
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    const gap = repeat ? Math.round(REPEAT_GAP_SECONDS * this.context.sampleRate) : 0;
    const buffer = this.context.createBuffer(1, samples.length + gap, this.context.sampleRate);
    const data = buffer.getChannelData(0);
    const scale = peak > 0 ? SOURCE_PEAK / peak : 0;
    for (let i = 0; i < samples.length; i++) data[i] = samples[i] * scale;
    return buffer;
  }

  /** Play a prepared sound now, repeating it if asked. Replaces what was playing. */
  play(buffer: AudioBuffer, repeat: boolean, when = this.context.currentTime): void {
    this.stop();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = repeat;
    source.connect(this.input);
    source.onended = () => {
      if (this.source === source) {
        this.source = null;
        this.startedAt = null;
      }
    };
    source.start(when);
    this.source = source;
    this.startedAt = when;
    this.period = buffer.duration;
  }

  stop(): void {
    if (!this.source) return;
    const source = this.source;
    this.source = null;
    this.startedAt = null;
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
    source.disconnect();
  }

  get playing(): boolean {
    return this.source !== null;
  }

  /** Seconds into the current repetition of the sound, or null when nothing plays. */
  position(): number | null {
    if (this.startedAt === null) return null;
    const t = this.context.currentTime - this.startedAt;
    if (t < 0) return 0;
    return this.period > 0 && this.source?.loop ? t % this.period : t;
  }
}
