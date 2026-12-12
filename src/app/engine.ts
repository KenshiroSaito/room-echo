// The display loop (spec 10-room-echo 4, 6). Owns the GPU solver and the renderer, follows the
// store, and every frame runs as many steps as the display speed asks for, then draws.
//
// Changes to walls, floor and source are applied as soon as the store changes, before the next
// frame's steps are submitted, so the very next step already sees the new walls (M1 criterion 2).
//
// "Listen" switches the loop into recording (spec 4.6, 5.7): the field is silenced, the
// recording pulse is played at the source, and steps run as fast as the GPU goes while the
// picture keeps drawing. The listener's ears are recorded on the GPU; the recording is read
// back in pieces to draw it and to stop once it has decayed by 60 dB.

import { FieldRenderer, type Exclusion, type FrameOptions } from '../gpu/render';
import { GpuSim, MAX_BATCH, type GpuContext } from '../gpu/solver';
import { COMPRESSION, StepClock, nextGain } from '../sim/display';
import { DEFAULT_ABSORBER, buildCoefficients } from '../sim/geometry';
import { DT, ENERGY_RATE, ROOM_SIZES } from '../sim/grid';
import { floorMaterial, floorSigma } from '../sim/materials';
import { ears } from '../sim/listener';
import {
  RECORDING_DEFAULT_STEPS,
  RECORDING_MAX_STEPS,
  RECORDING_STOP_DB,
  recordingPulse,
} from '../sim/recording';
import { cellChanges, type Point } from '../sim/sim';
import { DisplaySource } from '../sim/sources';
import { CELL_CM, cellOf, distance, rasterizeWalls, type Vec } from '../sim/walls';
import { sceneKey, useListen, type ListenState } from '../state/listen';
import { useStats } from '../state/stats';
import { useRoom, type RoomState } from '../state/store';
import type { AnalysisRequest, AnalysisResult } from './analysis.worker';

/**
 * After a clap or the start of the tone, the gain is held at 1 for this many steps: the clap
 * itself (180 steps) and its travel to 0.5 m. Otherwise the gain would race up while the field
 * is still silent and the arriving wave would flash.
 */
const GAIN_HOLD_STEPS = 260;
/** Cells this close to a playing tone are left out of the loudest-cell search. */
const TONE_EXCLUSION_CM = 30;
/** And from the top of the Energy scale, for clap and tone alike. */
const ENERGY_EXCLUSION_CM = 30;
/**
 * Frames the GPU may be behind before the loop skips one. A frame takes 3 ms of GPU time at
 * size M, but now and then the queue stalls for up to 50 ms (docs/measurements.md); three
 * frames in flight ride that out without dropping frames.
 */
const MAX_IN_FLIGHT = 3;
/** Steps per frame while recording: the picture still draws every few hundred steps. */
const RECORD_BATCH = 512;
/** The recording is read back after this many new steps (0.1 s of sound). */
const RECORD_CHUNK = 4800;
/** Windows of this many samples measure how far the recording has decayed (25 ms). */
const DECAY_WINDOW = 1200;

/** One recording in progress. */
interface RecordingRun {
  pulse: Float32Array;
  /** Steps submitted and samples read back so far. */
  done: number;
  read: number;
  reading: boolean;
  /** Where to stop, once the decay has reached −60 dB. */
  stopAt: number | null;
  left: Float32Array;
  right: Float32Array;
  /** Energy of each complete window of both ears. */
  windows: number[];
  /** Taken when the recording started, for the analysis and the "room changed" check. */
  scene: string;
  distances: [number, number];
  startedAt: number;
}

export class Engine {
  private readonly device: GPUDevice;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: FieldRenderer;
  private readonly source = new DisplaySource();
  private readonly clock = new StepClock(MAX_BATCH);
  private readonly values = new Float32Array(MAX_BATCH);
  private sim: GpuSim;
  /** The cells on screen, to find the ones a removed wall frees. */
  private cells: Uint8Array = new Uint8Array(0);
  /** Compression k of the tone mapping; a property so measurements can compare values. */
  compression = COMPRESSION;
  private gain = 1;
  private eventSteps = 0;
  private holdUntil = GAIN_HOLD_STEPS;
  private inFlight = 0;
  /** Display frames skipped because the GPU was behind (for the measurements). */
  skippedFrames = 0;
  private raf = 0;
  private lastTime = 0;
  private frameTimes: number[] = [];
  private unsubscribe: () => void = () => {};
  private unsubscribeListen: () => void = () => {};
  private run: RecordingRun | null = null;
  private worker: Worker | null = null;
  private destroyed = false;

  constructor(gpu: GpuContext, canvas: HTMLCanvasElement) {
    this.device = gpu.device;
    this.canvas = canvas;
    this.renderer = new FieldRenderer(gpu.device, canvas);
    this.sim = this.createSim(useRoom.getState());
  }

  /** Start the loop with an automatic clap at the source (spec 2, "First 10 seconds"). */
  start(): void {
    this.unsubscribe = useRoom.subscribe((state, prev) => this.follow(state, prev));
    this.unsubscribeListen = useListen.subscribe((state, prev) => this.followListen(state, prev));
    this.clap();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.unsubscribe();
    this.unsubscribeListen();
    this.sim.destroy();
    this.renderer.destroy();
    this.worker?.terminate();
  }

  /** The solver on screen, for the tests. */
  get solver(): GpuSim {
    return this.sim;
  }

  private sourceCell(state: RoomState): Point {
    return cellOf(state.source);
  }

  /** The cells of the listener's left and right ear. */
  private earCells(state: RoomState): [Point, Point] {
    const [left, right] = ears(state.listener);
    return [cellOf(left), cellOf(right)];
  }

  private build(state: RoomState): { cells: Uint8Array; coeff: Float32Array } {
    const { nx, ny } = ROOM_SIZES[state.size];
    const grid = rasterizeWalls(state.walls, nx, ny);
    const sigma = floorSigma(floorMaterial(state.floor).alpha);
    const coeff = buildCoefficients(grid, {
      absorber: DEFAULT_ABSORBER,
      uniformSigmaDt: sigma * DT,
    });
    return { cells: grid.cells, coeff };
  }

  private createSim(state: RoomState): GpuSim {
    const { nx, ny } = ROOM_SIZES[state.size];
    const { cells, coeff } = this.build(state);
    const at = this.sourceCell(state);
    const sim = new GpuSim(this.device, {
      nx,
      ny,
      coeff,
      absorber: DEFAULT_ABSORBER,
      source: at,
      probes: this.earCells(state),
      recordCapacity: RECORDING_MAX_STEPS,
      energyRate: ENERGY_RATE,
    });
    this.renderer.attach(sim, cells);
    this.cells = cells;
    return sim;
  }

  private follow(state: RoomState, prev: RoomState): void {
    if (this.destroyed) return;
    if (state.size !== prev.size) {
      this.abortRecording();
      this.sim.destroy();
      this.sim = this.createSim(state);
      this.restartEvent();
    } else if (state.walls !== prev.walls || state.floor !== prev.floor) {
      const { cells, coeff } = this.build(state);
      this.sim.setCoefficients(coeff, cellChanges(this.cells, cells));
      this.renderer.setCells(cells);
      this.cells = cells;
    }
    if (state.source !== prev.source) this.sim.setSource(this.sourceCell(state));
    if (state.listener !== prev.listener) this.sim.setProbes(this.earCells(state));
    if (state.resetCount !== prev.resetCount) {
      this.sim.clear();
      this.source.silence();
      this.restartEvent();
    }
    if (state.sourceType !== prev.sourceType || state.toneHz !== prev.toneHz) {
      const tone = state.sourceType === 'tone';
      this.source.setTone(tone, state.toneHz);
      if (tone && prev.sourceType !== 'tone') this.restartEvent();
    }
    if (state.clapCount !== prev.clapCount) this.clap();
    if (state.playing && !prev.playing) this.clock.reset();
  }

  private followListen(state: ListenState, prev: ListenState): void {
    if (this.destroyed) return;
    if (state.recordCount !== prev.recordCount) this.beginRecording();
  }

  /** Start recording the room's response at the listener (spec 5.7). */
  private beginRecording(): void {
    if (this.run) return;
    this.sendWarmUp();
    const room = useRoom.getState();
    // The display source and the tone stop; the field starts silent.
    if (room.sourceType === 'tone') room.setSourceType('clap');
    this.sim.clear();
    this.source.silence();
    this.restartEvent();
    this.sim.setProbes(this.earCells(room));
    // The Energy view's running average is not needed while recording; leaving it out lets
    // the steps run faster. It is switched back on afterwards.
    this.sim.setEnergyRate(0);
    this.sim.startRecording();
    const [left, right] = ears(room.listener);
    this.run = {
      pulse: recordingPulse(),
      done: 0,
      read: 0,
      reading: false,
      stopAt: null,
      left: new Float32Array(RECORDING_MAX_STEPS),
      right: new Float32Array(RECORDING_MAX_STEPS),
      windows: [],
      scene: sceneKey(room),
      distances: [distance(room.source, left) / 100, distance(room.source, right) / 100],
      startedAt: performance.now(),
    };
    useListen.setState({ status: 'recording', progress: 0, live: null });
  }

  /** The analysis worker, created on first use. */
  private analysisWorker(): Worker {
    this.worker ??= new Worker(new URL('./analysis.worker.ts', import.meta.url), {
      type: 'module',
    });
    return this.worker;
  }

  /**
   * Get the analysis code optimized while the first recording runs (analysis.worker.ts): one
   * job of a typical recording's length. A short job is not enough; the first job of full
   * length is the slow one. It is not sent when the page opens: on a busy machine it then took
   * the display of the first seconds down from 53 to 42 frames per second.
   */
  private warmedUp = false;

  private sendWarmUp(): void {
    if (this.warmedUp) return;
    this.warmedUp = true;
    const pulse = recordingPulse();
    const length = RECORDING_DEFAULT_STEPS;
    const ear = () => {
      const a = new Float32Array(length);
      for (let i = 0; i < length; i++) a[i] = pulse[i % pulse.length] * Math.exp(-i / 9600);
      return a;
    };
    const request: AnalysisRequest = { raw: [ear(), ear()], distances: [1.5, 1.5], warmUp: true };
    this.analysisWorker().postMessage(request, [request.raw[0].buffer, request.raw[1].buffer]);
  }

  private abortRecording(): void {
    if (!this.run) return;
    this.run = null;
    this.sim.setEnergyRate(ENERGY_RATE);
    const recorded = useListen.getState().recorded;
    useListen.setState({ status: recorded ? 'ready' : 'idle', progress: 0, live: null });
  }

  /** One frame of recording: submit a batch, read back what is new, decide when to stop. */
  private recordFrame(): void {
    const run = this.run!;
    const end = run.stopAt ?? RECORDING_MAX_STEPS;
    const n = Math.min(RECORD_BATCH, end - run.done);
    if (n > 0) {
      for (let i = 0; i < n; i++) {
        const k = run.done + i;
        this.values[i] = k < run.pulse.length ? run.pulse[k] : 0;
      }
      this.sim.submit(n, this.values);
      run.done += n;
      this.eventSteps += n;
    }
    const finished = run.done >= end;
    if (!run.reading && (run.done - run.read >= RECORD_CHUNK || (finished && run.read < end))) {
      run.reading = true;
      const from = run.read;
      void this.sim.readRecording(from).then(([left, right]) => {
        if (this.run !== run) return;
        run.left.set(left, from);
        run.right.set(right, from);
        run.read = from + left.length;
        run.reading = false;
        this.measureDecay(run);
        useListen.setState({
          live: [run.left.subarray(0, run.read), run.right.subarray(0, run.read)],
          progress: Math.min(1, run.read / this.expectedLength(run)),
        });
        if (run.read >= (run.stopAt ?? RECORDING_MAX_STEPS)) this.finishRecording(run);
      });
    }
  }

  /**
   * Window energies of the recording's first difference (see RECORDING_STOP_DB); sets stopAt
   * once the decay reaches −60 dB.
   */
  private measureDecay(run: RecordingRun): void {
    while ((run.windows.length + 1) * DECAY_WINDOW <= run.read) {
      const from = Math.max(1, run.windows.length * DECAY_WINDOW);
      let e = 0;
      for (let i = from; i < (run.windows.length + 1) * DECAY_WINDOW; i++) {
        const dl = run.left[i] - run.left[i - 1];
        const dr = run.right[i] - run.right[i - 1];
        e += dl * dl + dr * dr;
      }
      run.windows.push(e);
    }
    if (run.stopAt !== null) return;
    const peak = Math.max(0, ...run.windows);
    const peakIndex = run.windows.indexOf(peak);
    const last = run.windows.length - 1;
    const limit = peak * 10 ** (RECORDING_STOP_DB / 10);
    if (peak > 0 && last > peakIndex && run.windows[last] <= limit) {
      run.stopAt = Math.min(run.done, (last + 1) * DECAY_WINDOW);
    }
  }

  /** Best guess of the recording's length, for the progress ring. */
  private expectedLength(run: RecordingRun): number {
    if (run.stopAt !== null) return run.stopAt;
    const w = run.windows;
    const peakIndex = w.indexOf(Math.max(0, ...w));
    const recent = w.length - 1;
    if (peakIndex < 0 || recent - peakIndex < 8 || w[recent] <= 0) {
      return Math.max(RECORDING_DEFAULT_STEPS, run.done);
    }
    // Decay in dB per window over the windows since the peak, extended to −60 dB.
    const fallen = 10 * Math.log10(w[peakIndex] / w[recent]);
    const perWindow = fallen / (recent - peakIndex);
    if (perWindow <= 0) return RECORDING_MAX_STEPS;
    const windowsTo60 = peakIndex + -RECORDING_STOP_DB / perWindow;
    return Math.min(RECORDING_MAX_STEPS, Math.max(run.done, (windowsTo60 + 1) * DECAY_WINDOW));
  }

  private finishRecording(run: RecordingRun): void {
    this.run = null;
    this.clock.reset();
    this.sim.setEnergyRate(ENERGY_RATE);
    const recordMs = performance.now() - run.startedAt;
    const length = run.stopAt ?? run.read;
    useListen.setState({ status: 'analysing', progress: 1 });
    const raw: [Float32Array, Float32Array] = [
      run.left.slice(0, length),
      run.right.slice(0, length),
    ];
    // The worker gets copies; the raw recording stays here for the tests and measurements.
    const request: AnalysisRequest = {
      raw: [raw[0].slice(), raw[1].slice()],
      distances: run.distances,
    };
    const worker = this.analysisWorker();
    const started = performance.now();
    worker.onmessage = (event: MessageEvent<AnalysisResult>) => {
      if (this.destroyed || event.data.warmUp) return;
      const { response, listening } = event.data;
      useListen.setState({
        status: 'ready',
        live: null,
        recorded: {
          response,
          listening,
          raw,
          scene: run.scene,
          steps: length,
          recordMs,
          analysisMs: performance.now() - started,
        },
      });
    };
    worker.postMessage(request, [request.raw[0].buffer, request.raw[1].buffer]);
  }

  private clap(): void {
    this.source.clap();
    this.restartEvent();
  }

  /** A clap or tone start: the time readout starts from 0 and the gain is held at 1. */
  private restartEvent(): void {
    this.eventSteps = 0;
    this.holdUntil = GAIN_HOLD_STEPS;
    this.gain = 1;
  }

  /** Reused every frame, so the loop allocates (almost) nothing: less garbage to collect. */
  private readonly toneExclusion: Exclusion = { x: 0, y: 0, radius: TONE_EXCLUSION_CM / CELL_CM };
  private readonly energyExclusion: Exclusion = {
    x: 0,
    y: 0,
    radius: ENERGY_EXCLUSION_CM / CELL_CM,
  };
  private readonly options: FrameOptions = {
    rect: { x: 0, y: 0, width: 1, height: 1 },
    gain: 1,
    compression: COMPRESSION,
    mode: 'wave',
    relief: true,
    energyMax: 0,
    pressureExclusion: null,
    energyExclusion: null,
  };

  private readonly frame = (now: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = this.lastTime ? (now - this.lastTime) / 1000 : 0;
    this.lastTime = now;
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.skippedFrames++;
      return;
    }

    const state = useRoom.getState();
    const stage = state.stage;
    if (!stage) return;

    if (this.run) {
      this.recordFrame();
      if (this.eventSteps >= this.holdUntil) {
        this.gain = nextGain(this.gain, this.renderer.fieldMax, dt);
      }
    } else if (state.playing) {
      const steps = this.clock.advance(dt, state.slowdown);
      if (steps > 0) {
        this.source.fill(this.values, steps);
        this.sim.submit(steps, this.values);
        this.eventSteps += steps;
      }
      if (this.eventSteps >= this.holdUntil) {
        this.gain = nextGain(this.gain, this.renderer.fieldMax, dt);
      }
    }

    const scale = this.canvas.clientWidth > 0 ? this.canvas.width / this.canvas.clientWidth : 1;
    const at = this.sourceCell(state);
    this.toneExclusion.x = this.energyExclusion.x = at.x;
    this.toneExclusion.y = this.energyExclusion.y = at.y;
    const options = this.options;
    options.rect.x = stage.x * scale;
    options.rect.y = stage.y * scale;
    options.rect.width = stage.width * scale;
    options.rect.height = stage.height * scale;
    options.gain = this.gain;
    options.compression = this.compression;
    options.mode = state.view;
    options.relief = state.relief;
    options.energyMax = this.renderer.energyMax;
    options.pressureExclusion = state.sourceType === 'tone' ? this.toneExclusion : null;
    options.energyExclusion = this.energyExclusion;
    this.renderer.frame(options);
    this.inFlight++;
    this.device.queue.onSubmittedWorkDone().then(() => {
      this.inFlight--;
    });

    this.frameTimes.push(now);
    while (this.frameTimes.length > 0 && this.frameTimes[0] < now - 1000) this.frameTimes.shift();
    useStats.setState({
      eventSteps: this.eventSteps,
      gain: this.gain,
      fps: this.frameTimes.length,
      stepCount: this.sim.stepCount,
    });
  };

  /** Read the field on screen (tests and measurements). */
  readField(): Promise<Float32Array> {
    return this.sim.readField();
  }

  readEnergy(): Promise<Float32Array> {
    return this.sim.readEnergy();
  }

  /**
   * Run `steps` steps now, as fast as the GPU goes, with the current source (tests and
   * measurements: letting a standing wave build up without waiting at display speed).
   */
  async fastForward(steps: number): Promise<void> {
    let done = 0;
    while (done < steps) {
      const n = Math.min(MAX_BATCH, steps - done);
      this.source.fill(this.values, n);
      this.sim.submit(n, this.values);
      this.eventSteps += n;
      done += n;
      await this.device.queue.onSubmittedWorkDone();
    }
  }

  /** The cell that holds a point of the domain [cm]. */
  cellAt(p: Vec): Point {
    return cellOf(p);
  }
}
