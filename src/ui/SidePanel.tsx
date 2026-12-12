// Right panel (spec 10-room-echo 3): room size, wall material, floor, view and Listen.
// Prepared rooms arrive in M3.

import { play, recordMicrophone, stop } from '../audio/player';
import type { SoundId } from '../audio/sounds';
import type { ListenMode } from '../audio/engine';
import { ROOM_SIZES, type RoomSize } from '../sim/grid';
import { sceneKey, useListen } from '../state/listen';
import {
  FLOOR_MATERIALS,
  WALL_MATERIALS,
  reflectionFromAlpha,
  wallMaterial,
  type FloorMaterialId,
} from '../sim/materials';
import { useRoom } from '../state/store';
import { STRINGS } from '../strings';
import { SERIES } from '../styles/palette';
import controls from './controls.module.css';
import { ChevronIcon } from './icons';
import styles from './SidePanel.module.css';

const S = STRINGS.panel;
const SIZES: RoomSize[] = ['S', 'M', 'L'];

export function SidePanel() {
  const open = useRoom((s) => s.panelOpen);
  const setOpen = useRoom((s) => s.setPanelOpen);

  if (!open) {
    return (
      <button
        type="button"
        className={`${controls.panel} ${styles.tab}`}
        onClick={() => setOpen(true)}
        aria-label={S.show}
        title={S.show}
      >
        <ChevronIcon direction="left" />
      </button>
    );
  }

  return (
    <aside className={`${controls.panel} ${styles.panel}`} aria-label={S.label}>
      <button
        type="button"
        className={styles.hide}
        onClick={() => setOpen(false)}
        aria-label={S.hide}
        title={S.hide}
      >
        <ChevronIcon direction="right" size={18} />
      </button>
      <RoomSection />
      <MaterialSection />
      <FloorSection />
      <ViewSection />
      <ListenSection />
    </aside>
  );
}

function RoomSection() {
  const size = useRoom((s) => s.size);
  const setSize = useRoom((s) => s.setSize);
  const clearWalls = useRoom((s) => s.clearWalls);
  const resetRoom = useRoom((s) => s.resetRoom);
  const hasWalls = useRoom((s) => s.walls.length > 0);
  const { widthM, heightM } = ROOM_SIZES[size];
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{S.room}</h2>
      <div className={styles.row}>
        <span className={controls.label}>{S.size}</span>
        <div className={controls.segmented} role="group" aria-label={S.size}>
          {SIZES.map((id) => (
            <button
              key={id}
              type="button"
              className={controls.segment}
              aria-pressed={size === id}
              onClick={() => setSize(id)}
            >
              {id}
            </button>
          ))}
        </div>
        <span className={controls.value}>{S.sizeDetail(widthM, heightM)}</span>
      </div>
      <div className={styles.buttons}>
        <button type="button" className={controls.button} onClick={clearWalls} disabled={!hasWalls}>
          {S.clearWalls}
        </button>
        <button type="button" className={controls.button} onClick={resetRoom}>
          {S.resetRoom}
        </button>
      </div>
    </section>
  );
}

function MaterialSection() {
  const material = useRoom((s) => s.material);
  const setMaterial = useRoom((s) => s.setMaterial);
  const selected = wallMaterial(material);
  return (
    <section className={styles.section}>
      <h2 className={styles.heading} id="wall-material" title={S.wallMaterialNote}>
        {S.wallMaterial}
      </h2>
      <div className={styles.materials} role="radiogroup" aria-labelledby="wall-material">
        {WALL_MATERIALS.map((m, i) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={material === m.id}
            className={styles.material}
            onClick={() => setMaterial(m.id)}
          >
            <span className={controls.swatch} style={{ background: SERIES[i] }} />
            <span className={styles.materialName}>{STRINGS.materials[m.id]}</span>
          </button>
        ))}
      </div>
      <p className={styles.note}>
        {S.materialDetail(selected.alpha, reflectionFromAlpha(selected.alpha))}
      </p>
    </section>
  );
}

function FloorSection() {
  const floor = useRoom((s) => s.floor);
  const setFloor = useRoom((s) => s.setFloor);
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>
        <label htmlFor="floor">{S.floor}</label>
      </h2>
      <select
        id="floor"
        className={controls.select}
        title={S.floorNote}
        value={floor}
        onChange={(e) => setFloor(e.target.value as FloorMaterialId)}
      >
        {FLOOR_MATERIALS.map((m) => (
          <option key={m.id} value={m.id}>
            {`${STRINGS.floors[m.id]} · ${S.alpha(m.alpha)}`}
          </option>
        ))}
      </select>
    </section>
  );
}

function ViewSection() {
  const view = useRoom((s) => s.view);
  const setView = useRoom((s) => s.setView);
  const relief = useRoom((s) => s.relief);
  const setRelief = useRoom((s) => s.setRelief);
  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{S.view}</h2>
      <div className={styles.row}>
        <div className={controls.segmented} role="group" aria-label={S.view}>
          <button
            type="button"
            className={controls.segment}
            aria-pressed={view === 'wave'}
            onClick={() => setView('wave')}
          >
            {S.wave}
          </button>
          <button
            type="button"
            className={controls.segment}
            aria-pressed={view === 'energy'}
            onClick={() => setView('energy')}
          >
            {S.energy}
          </button>
        </div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={relief}
            disabled={view === 'energy'}
            onChange={(e) => setRelief(e.target.checked)}
          />
          {S.relief}
        </label>
      </div>
    </section>
  );
}

const SOUNDS: SoundId[] = ['clap', 'snare', 'voice', 'guitar', 'mic'];
const MODES: ListenMode[] = ['dry', 'room', 'snapshot'];

/** Listen (spec 3, 4.7, 5.9): record the room, then play sounds through it. */
function ListenSection() {
  const L = STRINGS.listen;
  const status = useListen((s) => s.status);
  const progress = useListen((s) => s.progress);
  const recorded = useListen((s) => s.recorded);
  const snapshot = useListen((s) => s.snapshot);
  const mode = useListen((s) => s.mode);
  const sound = useListen((s) => s.sound);
  const repeat = useListen((s) => s.repeat);
  const fillHigh = useListen((s) => s.fillHigh);
  const playing = useListen((s) => s.playing);
  const micReady = useListen((s) => s.micReady);
  const micRecording = useListen((s) => s.micRecording);
  const audioError = useListen((s) => s.audioError);
  const listen = useListen.getState();
  const scene = useRoom((s) => sceneKey(s));
  const busy = status === 'recording' || status === 'analysing';
  const outdated = recorded !== null && recorded.scene !== scene;

  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>{L.heading}</h2>
      <button
        type="button"
        className={`${controls.button} ${controls.primary} ${styles.listenButton}`}
        onClick={() => listen.requestRecording()}
        disabled={busy}
        title={L.recordTip}
      >
        {status === 'recording'
          ? L.recording(Math.round(progress * 100))
          : status === 'analysing'
            ? L.analysing
            : recorded
              ? L.recordAgain
              : L.record}
      </button>
      {recorded && (
        <div className={styles.listening}>
          {outdated && <Warning text={L.roomChanged} />}
          <div className={styles.row}>
            <label className={controls.label} htmlFor="sound">
              {L.sound}
            </label>
            <select
              id="sound"
              className={`${controls.select} ${styles.soundSelect}`}
              value={sound}
              onChange={(e) => listen.setSound(e.target.value as SoundId)}
            >
              {SOUNDS.map((id) => (
                <option key={id} value={id}>
                  {L.sounds[id]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`${controls.button} ${styles.playButton}`}
              onClick={() => (playing ? stop() : void play())}
              disabled={sound === 'mic' && !micReady}
            >
              {playing ? L.stop : L.play}
            </button>
          </div>
          {sound === 'mic' && (
            <button
              type="button"
              className={controls.button}
              onClick={() => void recordMicrophone()}
              disabled={micRecording}
            >
              {micRecording ? L.recordingMic : L.recordMic}
            </button>
          )}
          <div className={styles.row}>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={repeat}
                onChange={(e) => listen.setRepeat(e.target.checked)}
              />
              {L.repeat}
            </label>
            <label className={styles.check} title={L.fillHighTip}>
              <input
                type="checkbox"
                checked={fillHigh}
                onChange={(e) => listen.setFillHigh(e.target.checked)}
              />
              {L.fillHigh}
            </label>
          </div>
          <div className={styles.row}>
            <div className={controls.segmented} role="group" aria-label={L.hear} title={L.modeTip}>
              {MODES.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={controls.segment}
                  aria-pressed={mode === id}
                  disabled={id === 'snapshot' && !snapshot}
                  onClick={() => listen.setMode(id)}
                >
                  {L.modes[id]}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.row}>
            <button
              type="button"
              className={controls.button}
              onClick={() => listen.saveSnapshot()}
              disabled={snapshot === recorded}
            >
              {L.saveSnapshot}
            </button>
            {snapshot && (
              <span className={controls.label}>
                {L.snapshotSaved(
                  snapshot.response.rt60 !== null
                    ? STRINGS.response.rt60Value(snapshot.response.rt60)
                    : STRINGS.response.noRt60,
                )}
              </span>
            )}
          </div>
          {audioError && <Warning text={audioError} />}
        </div>
      )}
    </section>
  );
}

/** A warning: the status colour always comes with an icon and text (spec 00-common 4.2). */
function Warning({ text }: { text: string }) {
  return (
    <p className={styles.warning} role="status">
      <svg
        width={14}
        height={14}
        viewBox="0 0 14 14"
        aria-hidden="true"
        className={styles.warningIcon}
      >
        <path d="M7 1.5 L13 12.5 L1 12.5 Z" fill="none" stroke="currentColor" strokeWidth={1.4} />
        <path d="M7 5.5 V8.6" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" />
        <circle cx={7} cy={10.6} r={0.8} fill="currentColor" />
      </svg>
      <span>{text}</span>
    </p>
  );
}
