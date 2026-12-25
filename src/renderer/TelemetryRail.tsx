import { AudioLines, Crosshair, Flame, Gauge, Move, Radar, Rocket, ScanFace, Shield, Signal, Wind } from 'lucide-react';
import type { CSSProperties, PointerEvent } from 'react';
import { CameraSignalReadout } from './CameraSignalReadout';
import type { ConsoleFrame } from './fixtureDive';

export type SteerKey = 'W' | 'A' | 'S' | 'D' | 'R' | 'C';

interface TelemetryRailProps {
  view: ConsoleFrame;
  preview: boolean;
  use3D: boolean;
  controlsDisabled: boolean;
  assistActive: boolean;
  pushFps?: number | null;
  pulseConf?: number | null;
  onPing: () => void;
  onWhisper: () => void;
  onTorpedo: () => void;
  onFlare: () => void;
  onPreview: () => void;
  onCamera: () => void;
  onHold: (id: number, key: SteerKey) => void;
  onRelease: (id: number) => void;
  onTap: (key: SteerKey) => void;
}

const KEYS = [
  ['W', 'Forward throttle'], ['A', 'Steer left'], ['S', 'Reverse throttle'], ['D', 'Steer right'],
  ['R', 'Ascend'], ['C', 'Dive'],
] as const;

const PREDATOR_LABEL = {
  PATROL: 'PATROL', INVESTIGATE_ECHO: 'INVESTIGATING', HUNT: 'HUNTING', RETREAT: 'RETREATING',
} as const;
const DEGRADED_NOTE = 'BALLAST DEGRADED — PULSE + ACOUSTIC MODE';

function dialPoint(index: number, radius: number) {
  const radians = (154 + index * 232) * Math.PI / 180;
  return { x: 130 + Math.cos(radians) * radius, y: 101 + Math.sin(radians) * radius };
}

function AcousticDial({ view }: { view: ConsoleFrame }) {
  const { ringR, cabinNoise } = view.dive;
  const ratio = Math.min(1, ringR / 250);
  const inner = dialPoint(ratio, 62);
  const outer = dialPoint(ratio, 87);
  const start = dialPoint(0, 76);
  const end = dialPoint(1, 76);
  const warning = cabinNoise || ringR >= 65;
  return (
    <div className="hb-dial" data-warning={warning}>
      <div className="hb-dial-meta"><Gauge size={13} /> <span>ACOUSTIC FIELD</span><span>01 / SIG</span></div>
      <div className="hb-dial-body">
        <svg viewBox="0 0 260 158" aria-hidden="true">
          <path d={`M${start.x},${start.y} A76,76 0 1 1 ${end.x},${end.y}`} fill="none" stroke="#25483b" />
          {Array.from({ length: 49 }, (_, i) => {
            const f = i / 48;
            const a = dialPoint(f, i % 4 === 0 ? 70 : 75);
            const b = dialPoint(f, 83);
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={f < 0.36 ? '#5bdaaf' : f < 0.68 ? '#e5b466' : '#f86d69'}
              strokeOpacity={f <= ratio ? 1 : 0.63} strokeWidth={i % 4 === 0 ? 2.15 : 1.3} />;
          })}
          <line x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} stroke="#f3ffe8" strokeWidth="2.5" />
          <circle cx={outer.x} cy={outer.y} r="2.2" fill="#f3ffe8" />
          <text x="45" y="146" textAnchor="middle">0</text>
          <text x="215" y="146" textAnchor="middle">250+</text>
        </svg>
        <div className="hb-dial-reading">
          <strong>{Math.round(ringR)}<small> m</small></strong>
          <span>ACOUSTIC RADIUS</span>
          <span className="hb-dial-level"><i />{cabinNoise ? 'CABIN NOISE' : warning ? 'ELEVATED' : 'QUIET'}</span>
        </div>
      </div>
    </div>
  );
}

export function TelemetryRail({
  view, preview, use3D, controlsDisabled, assistActive, pushFps, pulseConf, onPing, onWhisper, onTorpedo, onFlare, onPreview, onCamera, onHold, onRelease, onTap,
}: TelemetryRailProps) {
  const { dive, frame, cooldownMs } = view;
  const lost = dive.status === 'SENSOR_STALE';
  const degraded = frame.sensorMode === 'PULSE_ACOUSTIC_DEGRADED';
  const optical = lost ? 0 : frame.opticalCode ? 68 : frame.pulseConf;
  const tank = Math.round(dive.oxygen);
  function hold(event: PointerEvent<HTMLButtonElement>, key: SteerKey) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    onHold(event.pointerId, key);
  }
  return (
    <aside className="hb-rail" aria-label="Dive telemetry and controls">
      <AcousticDial view={view} />
      <section className="hb-tank" aria-label="Oxygen supply">
        <div className="hb-rail-line"><span><Wind size={15} /> O₂ SUPPLY</span><strong>{tank}<small>%</small></strong></div>
        <div className="hb-tank-meter" role="progressbar" aria-label="Oxygen supply" aria-valuenow={tank}
          style={{ '--oxygen': `${tank}%` } as CSSProperties} />
      </section>
      <section className="hb-hull" data-hull={dive.hull} aria-label="Hull integrity">
        <div className="hb-rail-line"><span><Shield size={15} aria-hidden="true" /> HULL INTEGRITY</span>
          <strong>{dive.hull} / {dive.maxHull}</strong></div>
        <div className="hb-hull-plates" aria-hidden="true">
          {[1, 2, 3].map((plate) => <i key={plate} data-intact={plate <= dive.hull} />)}
        </div>
      </section>
      <section className="hb-rail-status" aria-label="Contact and sensor status">
        <div className="hb-rail-line hb-contact"><span><Crosshair size={15} /> PREDATOR</span>
          <b><i />{dive.leviathanStunMs > 0 ? 'STUNNED' : PREDATOR_LABEL[dive.predator.state]}</b></div>
        <div className="hb-rail-line"><span><Signal size={15} /> OPTICAL LOCK</span>
          <b className={optical < 90 ? 'hb-warning' : ''} title={dive.opticalHint || 'Synthetic optical reading'}>
            {lost ? 'OFFLINE' : `${optical}%`}</b></div>
        {(lost || dive.respiratoryLockPaused || degraded || dive.opticalHint) && (
          <div className="hb-sensor-note" title={degraded ? DEGRADED_NOTE : dive.opticalHint}>
            {lost ? 'SIGNAL LOST' : dive.respiratoryLockPaused ? 'RESPIRATORY LOCK PAUSED'
              : degraded ? DEGRADED_NOTE : dive.opticalHint}
          </div>
        )}
      </section>
      <section className="hb-controls" aria-label="Controls">
        <div className="hb-rail-line hb-steer"><span><Move size={16} /> Steer</span>
          <div className="hb-keys">{KEYS.map(([key, label]) => (
            <button key={key} type="button" className="hb-key"
              aria-label={label} disabled={controlsDisabled}
              onPointerDown={(event) => hold(event, key)} onPointerUp={(event) => onRelease(event.pointerId)}
              onPointerCancel={(event) => onRelease(event.pointerId)} onLostPointerCapture={(event) => onRelease(event.pointerId)}
              onClick={(event) => { if (event.detail === 0) onTap(key); }}>{key}</button>
          ))}</div>
        </div>
        <button type="button" className="hb-command" aria-label="Sonar ping" disabled={controlsDisabled || cooldownMs > 0} onClick={onPing}>
          <span><Radar size={16} /> Sonar ping</span>
          <span>{cooldownMs > 0 && <small>{(cooldownMs / 1000).toFixed(1)}s</small>}<kbd>SPACE</kbd></span>
        </button>
        {assistActive ? <button type="button" className="hb-command" aria-label="Decoy whisper" disabled={controlsDisabled} onClick={onWhisper}>
          <span><AudioLines size={16} /> Decoy whisper</span><kbd>F</kbd>
        </button> : <div className="hb-rail-line hb-command">
          <span><ScanFace size={16} /> Decoy</span><strong>Mouth words</strong>
        </div>}
        <div className="hb-ordnance-row" aria-label="Torpedoes and countermeasure flares">
          <button type="button" className="hb-ordnance-btn" aria-label="Fire acoustic torpedo"
            disabled={controlsDisabled || dive.torpedoAmmo <= 0 || dive.torpedoCooldownMs > 0} onClick={onTorpedo}>
            <span><Rocket size={13} aria-hidden="true" /> Torp <b>{dive.torpedoAmmo}/{dive.maxTorpedoes}</b></span>
            <kbd>E</kbd>
          </button>
          <button type="button" className="hb-ordnance-btn" aria-label="Deploy countermeasure flare"
            disabled={controlsDisabled || dive.flareCharges <= 0} onClick={onFlare}>
            <span><Flame size={13} aria-hidden="true" /> Flare <b>{dive.flareCharges}/{dive.maxFlares}</b></span>
            <kbd>Q</kbd>
          </button>
        </div>
        <div className="hb-extra-controls">
          <button type="button" aria-label="Toggle sensor preview" aria-pressed={preview} onClick={onPreview}>
            <ScanFace size={12} aria-hidden="true" /><kbd>P</kbd> PIP
          </button>
          <span><kbd>SHIFT</kbd> Boost</span>
          <button type="button" aria-label="Switch camera mode" disabled={!use3D} onClick={onCamera}><kbd>V</kbd> Cam</button>
        </div>
      </section>
    </aside>
  );
}
