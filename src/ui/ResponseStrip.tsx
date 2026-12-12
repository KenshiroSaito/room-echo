// The right half of the bottom strip (spec 10-room-echo 4.5): the response at the listener's
// ears, its decay curve and RT60. While recording, the raw recording grows from left to right;
// afterwards the corrected response is shown. During listening a line marks the playback
// position, and hovering shows a moment's time and how far sound travels in it.

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { playbackPosition } from '../audio/player';
import { SAMPLE_RATE, SPEED_OF_SOUND } from '../sim/grid';
import { useListen } from '../state/listen';
import { STRINGS } from '../strings';
import styles from './ResponseStrip.module.css';

const R = STRINGS.response;
/** The decay graph runs from 0 dB down to this. */
const DECAY_FLOOR_DB = -60;

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Fit a canvas to its CSS size at the device's pixel ratio; returns its context. */
function prepare(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d');
  context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  return context;
}

/** Both ears, one above the other, as min/max envelopes per pixel column. */
function drawWaveform(
  canvas: HTMLCanvasElement,
  channels: readonly Float32Array[],
  totalSteps: number,
): void {
  const context = prepare(canvas);
  if (!context) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  context.clearRect(0, 0, w, h);
  const lane = h / 2;
  let peak = 0;
  for (const c of channels) for (const v of c) peak = Math.max(peak, Math.abs(v));
  context.strokeStyle = cssVar('--grid');
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, lane);
  context.lineTo(w, lane);
  context.stroke();
  if (peak === 0) return;
  context.fillStyle = cssVar('--text-2');
  channels.forEach((c, ear) => {
    const mid = lane * ear + lane / 2;
    const half = lane / 2 - 2;
    const perPixel = totalSteps / w;
    for (let x = 0; x < w; x++) {
      const from = Math.floor(x * perPixel);
      const to = Math.min(c.length, Math.floor((x + 1) * perPixel));
      if (from >= c.length) break;
      let lo = 0;
      let hi = 0;
      for (let i = from; i < to; i++) {
        lo = Math.min(lo, c[i]);
        hi = Math.max(hi, c[i]);
      }
      const top = mid - (hi / peak) * half;
      const bottom = mid - (lo / peak) * half;
      context.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  });
}

/** The decay curve as a 2 px line from 0 dB to −60 dB (spec 00-common 4.5). */
function drawDecay(canvas: HTMLCanvasElement, decayDb: Float32Array): void {
  const context = prepare(canvas);
  if (!context) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  context.clearRect(0, 0, w, h);
  context.strokeStyle = cssVar('--grid');
  context.lineWidth = 1;
  for (const db of [0, -20, -40, -60]) {
    const y = 1 + (-db / -DECAY_FLOOR_DB) * (h - 2);
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(w, y);
    context.stroke();
  }
  context.strokeStyle = cssVar('--series-1');
  context.lineWidth = 2;
  context.lineJoin = 'round';
  context.beginPath();
  for (let x = 0; x < w; x++) {
    const i = Math.min(decayDb.length - 1, Math.floor((x / w) * decayDb.length));
    const db = Math.max(DECAY_FLOOR_DB, decayDb[i]);
    const y = 1 + (-db / -DECAY_FLOOR_DB) * (h - 2);
    if (x === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
}

export function ResponseStrip() {
  const status = useListen((s) => s.status);
  const live = useListen((s) => s.live);
  const recorded = useListen((s) => s.recorded);
  const playing = useListen((s) => s.playing);
  const wave = useRef<HTMLCanvasElement>(null);
  const decay = useRef<HTMLCanvasElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; steps: number } | null>(null);

  const channels = recorded ? recorded.response.computed : live;
  const totalSteps = recorded ? recorded.steps : Math.max(live?.[0].length ?? 0, SAMPLE_RATE);

  useEffect(() => {
    if (wave.current && channels) drawWaveform(wave.current, channels, totalSteps);
    if (decay.current && recorded) drawDecay(decay.current, recorded.response.decayDb);
  }, [channels, totalSteps, recorded]);

  // The playback line, moved straight in the DOM every frame (no React render).
  useEffect(() => {
    if (!playing || !recorded) return;
    let frame = 0;
    const el = line.current;
    const move = () => {
      const t = playbackPosition();
      const canvas = wave.current;
      if (el && canvas && t !== null) {
        const fraction = Math.min(1, (t * SAMPLE_RATE) / recorded.steps);
        el.style.transform = `translateX(${fraction * canvas.clientWidth}px)`;
        el.hidden = fraction >= 1;
      }
      frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
    return () => {
      cancelAnimationFrame(frame);
      if (el) el.hidden = true;
    };
  }, [playing, recorded]);

  const onHover = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    setHover({ x, steps: (x / rect.width) * totalSteps });
  };

  if (!channels) {
    return (
      <div className={styles.strip} aria-label={R.heading}>
        <span className={styles.empty}>
          {status === 'idle' ? R.waitingForRecording : STRINGS.listen.analysing}
        </span>
      </div>
    );
  }

  const rt60 = recorded?.response.rt60 ?? null;
  return (
    <div className={styles.strip} aria-label={R.heading}>
      <div className={styles.wave}>
        <span className={styles.title}>{R.heading}</span>
        <div className={styles.lanes}>
          <span className={styles.lane}>{R.left}</span>
          <span className={styles.lane}>{R.right}</span>
        </div>
        <div className={styles.plot}>
          <canvas
            ref={wave}
            className={styles.canvas}
            onPointerMove={onHover}
            onPointerLeave={() => setHover(null)}
            data-testid="response-wave"
          />
          <div ref={line} className={styles.playhead} hidden />
          {hover && (
            <div className={styles.cursor} style={{ transform: `translateX(${hover.x}px)` }}>
              <span className={styles.tooltip}>
                {R.hover(
                  (hover.steps / SAMPLE_RATE) * 1000,
                  (hover.steps / SAMPLE_RATE) * SPEED_OF_SOUND,
                )}
              </span>
            </div>
          )}
        </div>
      </div>
      <div className={styles.decay}>
        <span className={styles.title}>{R.decay}</span>
        <canvas ref={decay} className={styles.canvas} />
      </div>
      <div className={styles.headline} data-testid="rt60">
        <span className={styles.title}>{R.rt60}</span>
        <span className={styles.number}>
          {recorded ? (rt60 !== null ? R.rt60Value(rt60) : R.noRt60) : '…'}
        </span>
      </div>
    </div>
  );
}
