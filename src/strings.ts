// Every piece of text the screens show (spec 00-common 1). English only.

import type { FloorMaterialId, WallMaterialId } from './sim/materials';

/**
 * Two decimals, rounding halves up. Plain toFixed(2) shows 0.015 as 0.01, because 0.015 is
 * stored as 0.01499….
 */
function twoDecimals(x: number): string {
  return (Math.round(x * 100 + 1e-6) / 100).toFixed(2);
}

export const STRINGS = {
  appTitle: 'Room Echo',

  materials: {
    concrete: 'Concrete / tile',
    glass: 'Glass',
    plaster: 'Plasterboard',
    wood: 'Wood panel',
    curtain: 'Heavy curtain',
    foam: 'Acoustic foam',
  } satisfies Record<WallMaterialId, string>,

  floors: {
    tile: 'Tile',
    wood: 'Wood',
    carpet: 'Carpet',
    tatami: 'Tatami',
  } satisfies Record<FloorMaterialId, string>,

  tools: {
    label: 'Tools',
    wall: 'Wall',
    erase: 'Erase',
    source: 'Source',
    listener: 'Listener',
    listenerTip:
      'Listener (L): drag the head to move it, drag its nose to turn it. The two ear dots are where the sound is recorded.',
    undo: 'Undo',
    redo: 'Redo',
    wallTip:
      'Wall (W): drag to draw. Shift keeps it straight. Click a wall to give it the selected material.',
    eraseTip: 'Erase (E): trace over a wall to erase it, or cut a door or window opening.',
    sourceTip: 'Source (S): click anywhere to clap there. Drag the source to move it.',
    undoTip: 'Undo (⌘Z / Ctrl+Z)',
    redoTip: 'Redo (⇧⌘Z / Ctrl+Y)',
  },

  panel: {
    label: 'Room settings',
    hide: 'Hide panel',
    show: 'Show panel',
    room: 'Room',
    size: 'Size',
    sizeDetail: (widthM: number, heightM: number) => `${widthM} × ${heightM} m`,
    clearWalls: 'Clear walls',
    resetRoom: 'Reset room',
    wallMaterial: 'Wall material',
    wallMaterialNote: 'For walls drawn next. Click a wall with the Wall tool to change it.',
    floor: 'Floor',
    floorNote: 'Sets how fast the whole room decays.',
    view: 'View',
    wave: 'Wave',
    energy: 'Energy',
    relief: 'Relief',
    alpha: (alpha: number) => `α ${twoDecimals(alpha)}`,
    materialDetail: (alpha: number, reflection: number) =>
      `α ${twoDecimals(alpha)} · reflects ${Math.round(reflection * 100)}% head-on`,
  },

  strip: {
    label: 'Source and time',
    source: 'Source',
    clap: 'Clap',
    tone: 'Tone',
    clapAgain: 'Clap',
    clapAgainTip: 'Clap at the source (C)',
    frequency: 'Frequency',
    hz: 'Hz',
    speed: 'Speed',
    play: 'Play',
    pause: 'Pause',
    playTip: 'Play or pause (Space)',
  },

  stage: {
    hint: 'Click anywhere to clap',
    paused: 'Paused',
    toneLabel: (hz: number) => `${hz} Hz`,
    energyTop: '0 dB',
    energyBottom: '−40 dB',
    energyScale: 'Sound energy, relative to the loudest place',
  },

  listen: {
    heading: 'Listen',
    record: 'Listen',
    recordAgain: 'Record again',
    recordTip:
      'Record how this room answers a short pulse at the listener, then play sounds through it.',
    recording: (percent: number) => `Recording the room… ${percent}%`,
    analysing: 'Working out the response…',
    roomChanged: 'The room has changed since this recording. Record again to hear it.',
    sound: 'Sound',
    sounds: {
      clap: 'Clap',
      snare: 'Snare',
      voice: 'Voice',
      guitar: 'Guitar',
      mic: 'Your mic',
    },
    recordMic: 'Record 3 s',
    recordingMic: 'Recording…',
    micError: 'The microphone could not be used. Check the browser’s permission for it.',
    play: 'Play',
    stop: 'Stop',
    repeat: 'Repeat',
    hear: 'Hear',
    modes: { dry: 'Dry', room: 'This room', snapshot: 'Snapshot' },
    modeTip:
      'Dry: the sound 1 m away with no room. This room: through the latest recording. Snapshot: through the saved one.',
    saveSnapshot: 'Save as snapshot',
    snapshotSaved: (rt60: string) => `Saved · RT60 ${rt60}`,
    fillHigh: 'Fill in above 3.5 kHz',
    fillHighTip:
      'The grid computes sound up to about 4 kHz. Above that, a synthesized response (direct sound and decaying noise) stands in.',
  },

  response: {
    heading: 'Response at the listener',
    left: 'L',
    right: 'R',
    decay: 'Decay',
    rt60: 'RT60',
    rt60Value: (seconds: number) => `${seconds.toFixed(2)} s`,
    noRt60: '—',
    waitingForRecording: 'Press Listen to record this room',
    hover: (ms: number, metres: number) => `${ms.toFixed(1)} ms · ${metres.toFixed(2)} m travelled`,
  },

  noWebGpu: {
    title: 'This browser has no WebGPU',
    body: 'Room Echo computes the sound waves on the graphics card with WebGPU. Open it in a recent Chrome or Edge on a desktop or laptop computer.',
  },

  bench: {
    title: 'M0 bench',
    subtitle: 'Checks of the simulation core and its speed on this device',
    noWebGpu: 'This browser has no WebGPU, so nothing can be measured here.',
    adapter: 'GPU',
    running: 'Running',
    waiting: 'Waiting',
    done: 'All measurements finished',
    failed: 'Stopped by an error',
    pass: 'Pass',
    fail: 'Fail',
    checksHeading: 'Completion criteria',
    speedHeading: 'Speed',
    previewHeading: 'Free field',
    previewNote: 'No walls. A clap spreads in a circle and leaves through the edge.',
    criterion: 'Criterion',
    measured: 'Measured',
    limit: 'Limit',
    result: 'Result',
    size: 'Size',
    cells: 'Cells',
    stepsPerSecond: 'Steps per second',
    realTime: 'Speed vs real time',
    edge: '1 · Edge reflection, head-on',
    modes: '2 · Room resonances, 4.0 m × 3.0 m',
    wall: '3 · Wall reflection, head-on',
    agreement: '4 · GPU vs reference, 64 × 64, 1,000 steps',
    throughput: '5 · 48,000 steps at size M',
    edgeLimit: '≤ −30 dB',
    modesLimit: 'within 1 %',
    wallLimit: 'within ±0.05',
    agreementLimit: '≤ 1e-4 of peak',
    throughputLimit: '≤ 30 s',
    worst: 'worst',
    clap: 'clap',
    pulse: 'pulse',
    theory: 'theory',
    maxError: 'largest error',
    expected: 'expected',
    json: 'Results as JSON',
  },
} as const;
