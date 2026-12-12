// Recording the room and listening to it (spec 10-room-echo 3, 4.5–4.7). The engine records;
// the player (src/audio/player.ts) plays; React shows both from here.

import { create } from 'zustand';
import type { ListenMode } from '../audio/engine';
import type { SoundId } from '../audio/sounds';
import type { RoomResponse } from '../sim/response';

export type ListenStatus = 'idle' | 'recording' | 'analysing' | 'ready';

export interface Recorded {
  response: RoomResponse;
  /** What each ear hears: with the band above 3.5 kHz filled in, and without (spec 5.9). */
  listening: { filled: [Float32Array, Float32Array]; plain: [Float32Array, Float32Array] };
  /** The raw recording at the two ears, before calibration. */
  raw: [Float32Array, Float32Array];
  /** What was recorded, to tell when the room has changed since. */
  scene: string;
  /** Steps recorded. */
  steps: number;
  /** Wall-clock time spent recording and working out the response [ms]. */
  recordMs: number;
  analysisMs: number;
}

export interface ListenState {
  status: ListenStatus;
  /** 0 … 1 while recording. */
  progress: number;
  /** The raw recording so far (left, right), drawn while recording. */
  live: [Float32Array, Float32Array] | null;
  /** The latest finished recording. */
  recorded: Recorded | null;
  /** A recording kept for comparison (spec 4.7). */
  snapshot: Recorded | null;

  mode: ListenMode;
  sound: SoundId;
  repeat: boolean;
  /** Synthesized band above 3.5 kHz (spec 5.9). */
  fillHigh: boolean;
  playing: boolean;
  /** A microphone recording exists. */
  micReady: boolean;
  micRecording: boolean;
  /** Something went wrong with audio (no permission, no device), shown in the panel. */
  audioError: string | null;

  /** Bumped to ask the engine to record. */
  recordCount: number;

  requestRecording(): void;
  setMode(mode: ListenMode): void;
  setSound(sound: SoundId): void;
  setRepeat(repeat: boolean): void;
  setFillHigh(fillHigh: boolean): void;
  saveSnapshot(): void;
}

export const useListen = create<ListenState>()((set, get) => ({
  status: 'idle',
  progress: 0,
  live: null,
  recorded: null,
  snapshot: null,
  mode: 'room',
  sound: 'clap',
  repeat: true,
  fillHigh: true,
  playing: false,
  micReady: false,
  micRecording: false,
  audioError: null,
  recordCount: 0,

  requestRecording: () => {
    if (get().status === 'recording' || get().status === 'analysing') return;
    set({ recordCount: get().recordCount + 1 });
  },
  setMode: (mode) => {
    if (mode === 'snapshot' && !get().snapshot) return;
    set({ mode });
  },
  setSound: (sound) => set({ sound }),
  setRepeat: (repeat) => set({ repeat }),
  setFillHigh: (fillHigh) => set({ fillHigh }),
  saveSnapshot: () => {
    const recorded = get().recorded;
    if (recorded) set({ snapshot: recorded });
  },
}));

/** A short string that changes whenever anything the response depends on changes. */
export function sceneKey(scene: {
  size: string;
  walls: unknown;
  floor: string;
  source: unknown;
  listener: unknown;
}): string {
  return JSON.stringify([scene.size, scene.walls, scene.floor, scene.source, scene.listener]);
}
