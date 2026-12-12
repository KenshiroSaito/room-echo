// Connects the listening graph to the page: one AudioContext at 48 kHz, created on the first
// press of Play (browsers allow sound only after a gesture), the source sounds, the
// microphone, and the responses from the listen store.

import { useListen, type Recorded } from '../state/listen';
import { STRINGS } from '../strings';
import { AUDIO_SAMPLE_RATE, ListeningGraph } from './engine';
import { MIC_SECONDS, VOICE_URL, synthesize, type SoundId } from './sounds';

let graph: ListeningGraph | null = null;
const sounds = new Map<SoundId, Float32Array>();
let animation = 0;

/** The listening graph, created on first use. */
function ensureGraph(): ListeningGraph {
  if (!graph) {
    const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE });
    graph = new ListeningGraph(context);
    applyResponses();
    graph.setMode(useListen.getState().mode);
  }
  return graph;
}

function responsesOf(recorded: Recorded, fillHigh: boolean): [Float32Array, Float32Array] {
  return fillHigh ? recorded.listening.filled : recorded.listening.plain;
}

/** Give the graph the current recording and snapshot, with or without the high band. */
function applyResponses(): void {
  if (!graph) return;
  const { recorded, snapshot, fillHigh } = useListen.getState();
  if (recorded) {
    const [left, right] = responsesOf(recorded, fillHigh);
    graph.setRoomResponse(left, right);
  }
  graph.setSnapshotResponse(snapshot ? responsesOf(snapshot, fillHigh) : null);
}

async function loadSound(id: SoundId, rate: number): Promise<Float32Array | null> {
  const cached = sounds.get(id);
  if (cached) return cached;
  if (id === 'mic') return null;
  let samples: Float32Array;
  if (id === 'voice') {
    const context = ensureGraph().context;
    const data = await (await fetch(VOICE_URL)).arrayBuffer();
    samples = (await context.decodeAudioData(data)).getChannelData(0).slice();
  } else {
    samples = synthesize(id, rate);
  }
  sounds.set(id, samples);
  return samples;
}

/** Play the chosen sound through the chosen path. */
export async function play(): Promise<void> {
  const g = ensureGraph();
  const context = g.context as AudioContext;
  if (context.state === 'suspended') await context.resume();
  const { sound, repeat } = useListen.getState();
  const samples = await loadSound(sound, context.sampleRate);
  if (!samples) return;
  g.play(g.prepare(samples, repeat), repeat);
  useListen.setState({ playing: true });
  const watch = () => {
    if (!graph?.playing) {
      useListen.setState({ playing: false });
      return;
    }
    animation = requestAnimationFrame(watch);
  };
  cancelAnimationFrame(animation);
  animation = requestAnimationFrame(watch);
}

export function stop(): void {
  graph?.stop();
  useListen.setState({ playing: false });
}

/** The graph, for the tests: whether the same sound keeps playing across switches. */
export function currentGraph(): ListeningGraph | null {
  return graph;
}

/** Seconds into the sound now playing, for the line across the waveform. */
export function playbackPosition(): number | null {
  return graph?.position() ?? null;
}

/** Record 3 seconds from the microphone and use them as the "Your mic" sound (spec 5.9). */
export async function recordMicrophone(): Promise<void> {
  const g = ensureGraph();
  useListen.setState({ micRecording: true, audioError: null });
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, MIC_SECONDS * 1000));
    recorder.stop();
    await done;
    for (const track of stream.getTracks()) track.stop();
    const data = await new Blob(chunks).arrayBuffer();
    const decoded = await g.context.decodeAudioData(data);
    sounds.set('mic', decoded.getChannelData(0).slice());
    useListen.setState({ micReady: true, sound: 'mic' });
  } catch {
    useListen.setState({ audioError: STRINGS.listen.micError });
  } finally {
    useListen.setState({ micRecording: false });
  }
}

// Follow the store: the path heard, the responses, and the high band.
useListen.subscribe((state, prev) => {
  if (!graph) return;
  if (state.mode !== prev.mode) graph.setMode(state.mode);
  if (
    state.recorded !== prev.recorded ||
    state.snapshot !== prev.snapshot ||
    state.fillHigh !== prev.fillHigh
  ) {
    applyResponses();
  }
  if (state.sound !== prev.sound || state.repeat !== prev.repeat) {
    if (graph.playing) void play();
  }
});
