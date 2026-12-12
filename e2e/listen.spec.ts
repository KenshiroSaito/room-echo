// Listening, in real Chrome with WebGPU: the M2 completion criteria (spec 10-room-echo 7) and
// the screenshots of the listening screens. Measured values go to
// test-results/listen-results.json for docs/measurements.md.

import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fft } from '../src/sim/analysis';
import { SAMPLE_RATE } from '../src/sim/grid';
import { recordingPulse } from '../src/sim/recording';

const SHOTS = 'docs/screenshots';
const results: Record<string, unknown> = {};

type Vec = [number, number];
interface WallSpec {
  a: Vec;
  b: Vec;
  m: string;
}

test.describe.configure({ mode: 'serial' });

test.afterAll(() => {
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/listen-results.json', JSON.stringify(results, null, 2));
});

async function openApp(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('/?test');
  await page.waitForFunction(() => !!window.__roomEcho);
  return problems;
}

/** Replace the scene; the listener is given as position and facing angle. */
async function scene(
  page: Page,
  options: { walls: WallSpec[]; source: Vec; listener: [number, number, number]; floor?: string },
): Promise<void> {
  await page.evaluate((o) => {
    const room = window.__roomEcho!.room;
    room.setState({
      walls: o.walls as never,
      source: o.source,
      listener: o.listener,
      floor: (o.floor ?? 'wood') as never,
    });
  }, options);
}

interface Recording {
  steps: number;
  rt60: number | null;
  highBandDecay: number | null;
  directLevel: [number, number];
  left: number[];
  recordMs: number;
  analysisMs: number;
}

/** Record the room and wait for the response. */
async function record(page: Page): Promise<Recording> {
  return page.evaluate(
    () =>
      new Promise<Recording>((resolve) => {
        const { listen } = window.__roomEcho!;
        const unsubscribe = listen.subscribe((s, p) => {
          if (s.status === 'ready' && p.status !== 'ready' && s.recorded) {
            unsubscribe();
            const r = s.recorded;
            resolve({
              steps: r.steps,
              rt60: r.response.rt60,
              highBandDecay: r.response.highBandDecay,
              directLevel: r.response.directLevel,
              left: Array.from(r.response.computed[0]),
              recordMs: r.recordMs,
              analysisMs: r.analysisMs,
            });
          }
        });
        listen.getState().requestRecording();
      }),
  );
}

/** |X(f)| on 16384 bins. */
function magnitude(signal: ArrayLike<number>): Float64Array {
  const n = 16384;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < Math.min(n, signal.length); i++) re[i] = signal[i];
  fft(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

test('criterion 1: the corrected free-field response is flat at 0.5, 1 and 2 m', async ({
  page,
}) => {
  await openApp(page);
  const pulse = magnitude(recordingPulse());
  const bin = (hz: number) => Math.round((hz * 16384) / SAMPLE_RATE);
  const spreads: Record<string, { spreadDb: number; meanDb: number; steps: number }> = {};
  for (const metres of [0.5, 1, 2]) {
    // The listener faces the source; its left ear lies on the axis plane 8.5 cm to the side.
    await scene(page, { walls: [], source: [250, 300], listener: [250 + metres * 100, 300, 180] });
    const r = await record(page);
    const m = magnitude(r.left);
    const db: number[] = [];
    for (let k = bin(200); k <= bin(4000); k++) db.push(20 * Math.log10(m[k] / pulse[k]));
    const mean = db.reduce((a, b) => a + b, 0) / db.length;
    const spread = Math.max(...db.map((d) => Math.abs(d - mean)));
    spreads[`${metres} m`] = { spreadDb: spread, meanDb: mean, steps: r.steps };
  }
  results.criterion1 = spreads;
  for (const s of Object.values(spreads)) expect(s.spreadDb).toBeLessThan(3);
});

test('criterion 2: a tile floor and a carpet floor give different RT60', async ({ page }) => {
  await openApp(page);
  const rooms: Record<string, Omit<Recording, 'left'>> = {};
  for (const floor of ['tile', 'carpet']) {
    await page.evaluate((f) => {
      const room = window.__roomEcho!.room;
      room.getState().resetRoom();
      room.setState({ floor: f as never });
    }, floor);
    const { left, ...rest } = await record(page);
    void left;
    rooms[floor] = rest;
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/m2-response-${floor}.png` });
  }
  results.criterion2 = rooms;
  expect(rooms.tile.rt60).not.toBeNull();
  expect(rooms.carpet.rt60).not.toBeNull();
  expect(rooms.tile.rt60! / rooms.carpet.rt60!).toBeGreaterThan(1.5);
});

test('criterion 3: a wall between the source and the listener weakens the direct sound', async ({
  page,
}) => {
  await openApp(page);
  // Source and listener 2 m apart; the wall, when there, is 2 m long and halfway between.
  const source: Vec = [300, 300];
  const listener: [number, number, number] = [500, 300, 180];
  const directPeak = (r: Recording) => {
    // The direct sound's peak in the computed band: within 1 ms of its arrival.
    const at = Math.round(64 + (2 / 343) * SAMPLE_RATE);
    let peak = 0;
    for (let i = at - 48; i <= at + 48; i++) peak = Math.max(peak, Math.abs(r.left[i] ?? 0));
    return peak;
  };
  await scene(page, { walls: [], source, listener });
  const open = await record(page);
  await scene(page, {
    walls: [{ a: [400, 200], b: [400, 400], m: 'concrete' }],
    source,
    listener,
  });
  const blocked = await record(page);
  await page.evaluate(() => window.__roomEcho!.room.setState({ playing: false }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/m2-wall-blocks-direct.png` });
  const lowDropDb = 20 * Math.log10(directPeak(open) / directPeak(blocked));
  const highDropDb = 20 * Math.log10(open.directLevel[0] / blocked.directLevel[0]);
  results.criterion3 = {
    computedBandDirectPeak: {
      open: directPeak(open),
      blocked: directPeak(blocked),
      dropDb: lowDropDb,
    },
    synthesizedBandDirect: {
      open: open.directLevel[0],
      blocked: blocked.directLevel[0],
      dropDb: highDropDb,
    },
  };
  expect(lowDropDb).toBeGreaterThan(6);
  expect(highDropDb).toBeGreaterThan(6);
});

test('criterion 4: Dry, This room and Snapshot switch without stopping the sound', async ({
  page,
}) => {
  await openApp(page);
  await record(page);
  await page.getByRole('button', { name: 'Save as snapshot' }).click();
  await page.evaluate(() => window.__roomEcho!.room.setState({ floor: 'carpet' as never }));
  await record(page);
  await page.getByRole('combobox', { name: 'Sound' }).selectOption('guitar');
  // A real gesture starts the audio.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction(() => window.__roomEcho!.audio.currentGraph()?.playing === true);
  const before = await page.evaluate(() => {
    const g = window.__roomEcho!.audio.currentGraph()!;
    return { startedAt: g.startedAt, state: (g.context as AudioContext).state };
  });
  const seen: { mode: string; playing: boolean; startedAt: number | null }[] = [];
  for (const name of ['Dry', 'Snapshot', 'This room']) {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(250);
    seen.push(
      await page.evaluate(() => {
        const g = window.__roomEcho!.audio.currentGraph()!;
        return { mode: g.getMode(), playing: g.playing, startedAt: g.startedAt };
      }),
    );
  }
  await page.screenshot({ path: `${SHOTS}/m2-listening.png` });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  expect(before.state).toBe('running');
  for (const s of seen) {
    expect(s.playing).toBe(true);
    expect(s.startedAt).toBe(before.startedAt);
  }

  // The same switches rendered offline: the sound continues through both crossfades.
  const windows = await page.evaluate(async () => {
    const { audio, listen } = window.__roomEcho!;
    const { recorded, snapshot } = listen.getState();
    const context = new OfflineAudioContext(2, 3 * 48000, 48000);
    const graph = new audio.ListeningGraph(context);
    graph.setRoomResponse(...recorded!.listening.filled);
    graph.setSnapshotResponse(snapshot!.listening.filled);
    graph.play(graph.prepare(audio.synthesize('guitar', 48000), false), false, 0);
    graph.setMode('dry', 1);
    graph.setMode('snapshot', 2);
    const out = (await context.startRendering()).getChannelData(0);
    const rms: number[] = [];
    for (let w = 0; w < 140; w++) {
      let s = 0;
      for (let i = 0; i < 960; i++) s += out[w * 960 + i] ** 2;
      rms.push(Math.sqrt(s / 960));
    }
    return rms;
  });
  // 20 ms windows from 0.4 s to 2.6 s (the guitar sounds throughout): none falls silent,
  // and none at a switch drops below a third of its neighbours.
  const around = (w: number) => (windows[w - 3] + windows[w + 3]) / 2;
  const switchDips = [50, 100].map((w) =>
    Math.min(...[w - 1, w, w + 1].map((k) => windows[k] / around(k))),
  );
  results.criterion4 = { sameSoundAcrossSwitches: true, quietestWindowAtSwitch: switchDips };
  for (let w = 20; w < 130; w++) expect(windows[w]).toBeGreaterThan(1e-3);
  for (const dip of switchDips) expect(dip).toBeGreaterThan(1 / 3);
});

test('criterion 5: the limiter keeps the sound below full scale', async ({ page }) => {
  await openApp(page);
  // The most reverberant floor and the loudest, longest sounds.
  await page.evaluate(() => window.__roomEcho!.room.setState({ floor: 'tile' as never }));
  await record(page);
  const peaks = await page.evaluate(async () => {
    const { audio, listen } = window.__roomEcho!;
    const { recorded } = listen.getState();
    const render = async (sound: 'clap' | 'snare' | 'guitar', limiter: boolean) => {
      const context = new OfflineAudioContext(2, 5 * 48000, 48000);
      const graph = new audio.ListeningGraph(context, { limiter });
      graph.setRoomResponse(...recorded!.listening.filled);
      graph.play(graph.prepare(audio.synthesize(sound, 48000), true), true, 0);
      const buffer = await context.startRendering();
      let peak = 0;
      for (let ch = 0; ch < 2; ch++) {
        for (const v of buffer.getChannelData(ch)) peak = Math.max(peak, Math.abs(v));
      }
      return peak;
    };
    const out: Record<string, { withLimiter: number; without: number }> = {};
    for (const sound of ['clap', 'snare', 'guitar'] as const) {
      out[sound] = { withLimiter: await render(sound, true), without: await render(sound, false) };
    }
    return out;
  });
  results.criterion5 = peaks;
  for (const p of Object.values(peaks)) expect(p.withLimiter).toBeLessThanOrEqual(1);
});

test('screens: recording in progress and the listener tool', async ({ page }) => {
  const problems = await openApp(page);
  await page.getByRole('button', { name: /^Listener/ }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/m2-listener-tool.png` });
  await page.getByRole('button', { name: 'Listen', exact: true }).click();
  await page.waitForFunction(() => window.__roomEcho!.listen.getState().progress > 0.3);
  await page.screenshot({ path: `${SHOTS}/m2-recording.png` });
  await page.waitForFunction(() => window.__roomEcho!.listen.getState().status === 'ready', null, {
    timeout: 120_000,
  });
  expect(problems).toEqual([]);
});
