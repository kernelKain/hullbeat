import { Activity, ArrowRight, Check, Circle, Eye, ScanFace, Sun, VolumeX, Waves, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { BiometricFrame } from '../shared/contracts';
import { previewCssFilter, type CameraLightStats, type CameraPreset } from './cameraOptimizer';
import { CameraSignalReadout } from './CameraSignalReadout';
import { EQUALIZATION_TARGET_MS, PULSE_LOCK_TARGET_MS, EqualizationTracker, INITIAL_EQUALIZATION, type EqualizationSnapshot } from './equalization';
import { SonarConsole } from './SonarConsole';
import './consent.css';
import './equalization.css';

interface EqualizationScreenProps {
  snapshot: EqualizationSnapshot;
  liveStream?: MediaStream | null;
  lowLight?: boolean;
  cameraPreset?: CameraPreset;
  lightStats?: CameraLightStats | null;
  onCameraPresetChange?: (preset: CameraPreset) => void;
  previewMode?: 'live' | 'synthetic';
  notice?: string | null;
  onEnter: () => void;
  onAbort: () => void;
  previewProfile?: 'steady' | 'obscured';
  onPreviewProfile?: (profile: 'steady' | 'obscured') => void;
}

const MILESTONES = [
  ['01 OPTICAL', 'OPTICAL'], ['02 PULSE LOCK', 'PULSE_LOCK'], ['03 CHEST BALLAST', 'CHEST_BALLAST'],
] as const;

const EYE_GUIDE = {
  MISSING: 'Center your face in even light',
  OPEN: 'Look straight ahead with both eyes open',
  CLOSE: 'Close both eyes for 1 second, then reopen',
  REOPEN: 'Closure detected. Open your eyes',
  READY: 'Eye control calibrated',
  BLINK_ONLY: 'Blink sensor only. Face the camera for eye tracking',
} as const;

function clock(ms: number) {
  return `00:${String(Math.min(30, Math.floor(ms / 1000))).padStart(2, '0')}`;
}

function number(value: number | null) {
  return value !== null && Number.isFinite(value) ? Math.round(value) : '—';
}

function FrameGuide({ synthetic }: { synthetic: boolean }) {
  return <svg className="equalization-guide" viewBox="0 0 640 480" aria-hidden="true">
    {synthetic && <g className="equalization-wireframe">
      <path d="M0 96h640M0 192h640M0 288h640M0 384h640M128 0v480M256 0v480M384 0v480M512 0v480" />
      <path className="equalization-silhouette"
        d="M320 84c-49 0-72 30-72 77s24 95 72 102c48-7 72-55 72-102S369 84 320 84ZM274 239v42l-76 30q-30 13-38 49l-10 46h340l-10-46q-8-36-38-49l-76-30v-42M248 160l72 24 72-24M320 84v179m-46 18 46 38 46-38m-168 30 25 95m219-95-25 95M264 189l56 58 56-58M279 153h16m50 0h16" />
    </g>}
    <path className="equalization-framing"
      d="M105 130V57h77m276 0h77v73m0 203v73h-77m-276 0h-77v-73M205 158h-41m271 0h41M320 57v20m0 309v20" />
  </svg>;
}

export function EqualizationScreen({
  snapshot, liveStream, lowLight = false, cameraPreset = 'auto', lightStats = null, onCameraPresetChange, previewMode = 'live', notice, onEnter, onAbort, previewProfile, onPreviewProfile,
}: EqualizationScreenProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const synthetic = previewMode === 'synthetic';
  useEffect(() => {
    const video = videoRef.current;
    if (!video || synthetic || !liveStream) return;
    video.srcObject = liveStream;
    return () => { if (video.srcObject === liveStream) video.srcObject = null; };
  }, [liveStream, synthetic]);

  const full = snapshot.entryMode === 'FULL_TELEMETRY';
  const chestLow = snapshot.latestFrame !== null && snapshot.breathConf < 45 && (snapshot.elapsedMs >= PULSE_LOCK_TARGET_MS || snapshot.opticalCode === 7);
  const activeStage = MILESTONES.findIndex(([, phase]) => phase === snapshot.phase);
  const checks = [
    { label: 'Framing', Icon: ScanFace, ok: snapshot.framingOk },
    { label: 'Illumination', Icon: Sun, ok: snapshot.lightOk },
    { label: 'Eye Closure', Icon: Eye, ok: snapshot.eyeCalibration === 'READY' },
    { label: 'Cabin Silence', Icon: VolumeX, ok: snapshot.silentOk },
  ];

  return <main className="manifest-shell equalization-shell">
    <span className="hb-bezel-mark" aria-hidden="true">HB–02 / DIVE EQUALIZATION</span>
    <i className="hb-screw hb-screw-nw" aria-hidden="true" /><i className="hb-screw hb-screw-ne" aria-hidden="true" />
    <i className="hb-screw hb-screw-sw" aria-hidden="true" /><i className="hb-screw hb-screw-se" aria-hidden="true" />
    <div className="manifest-screen equalization-screen">
      <header className="manifest-header">
        <div className="manifest-brand">
          <svg className="hb-emblem" viewBox="0 0 40 40" aria-hidden="true">
            <circle cx="20" cy="20" r="17.5" /><circle className="hb-emblem-ring" cx="20" cy="20" r="11" />
            <path d="M5 21h8l3-6 4 12 4-14 3 8h8M20 2v5m0 26v5M2 20h5m26 0h5M20 20l10-10" />
          </svg>
          <h1>HULLBEAT</h1><span className="manifest-badge">DIVE EQUALIZATION</span>
        </div>
      </header>

      <div className="equalization-content">
        <section className="equalization-optics" aria-labelledby="equalization-framing-label">
          <div className="equalization-optics-meta"><h2 id="equalization-framing-label">OPTICAL CHANNEL <span>/ 01</span></h2>
            <span className="equalization-source">{synthetic ? 'SYNTHETIC · CAMERA OFF' : 'LIVE · LOCAL CAMERA'}</span>
          </div>
          <div className="equalization-view">
            {!synthetic && <video ref={videoRef} className="equalization-video"
              style={{ filter: previewCssFilter(cameraPreset, lightStats?.luma ?? (lowLight ? 50 : 110), lightStats?.backlit, lightStats?.gain) }}
              aria-label="Mirrored live camera preview" autoPlay muted playsInline />}
            <FrameGuide synthetic={synthetic} />
            <span className="equalization-guide-label" role="status" data-ready={snapshot.eyeCalibration === 'READY'}>
              {synthetic ? 'HEAD & UPPER-CHEST FRAMING GUIDE' : EYE_GUIDE[snapshot.eyeCalibration]}
            </span>
            <div className="equalization-optical-chip" data-ok={snapshot.framingOk}>
              {snapshot.framingOk ? 'FRAMING LOCKED — OK' : snapshot.opticalHint || 'WAITING FOR OPTICAL LOCK'}
            </div>
          </div>
          <div className="equalization-cam-bar">
            <CameraSignalReadout pushFps={lightStats?.pushFps} pulseConf={snapshot.latestFrame ? snapshot.pulseConf : null} />
            {!synthetic && <span className="equalization-luma-badge" data-low={lowLight || lightStats?.backlit}>
              <span role="status">{lightStats?.statusLabel ?? 'FACE LIGHT: CALIBRATING…'}</span>
              {lightStats && ` · FACE LIGHT ${lightStats.luma}/255`}
            </span>}
            {onCameraPresetChange && <label>CAM ENHANCE&nbsp;
              <select aria-label="Camera enhancement preset" value={cameraPreset}
                onChange={(e) => onCameraPresetChange(e.currentTarget.value as CameraPreset)}>
                <option value="auto">Auto (rPPG-safe)</option>
                <option value="lowlight">Low-Light Boost</option>
                <option value="contrast">High Contrast Preview</option>
                <option value="raw">Raw Sensor</option>
              </select>
            </label>}
          </div>
          <p className="equalization-caption">Keep your face and upper chest in view. Follow the eye prompt once. If skipped, the game estimates your threshold from open eyes.</p>
          {synthetic && onPreviewProfile && <label className="equalization-profile">Signal profile
            <select value={previewProfile} onChange={(event) => onPreviewProfile(event.currentTarget.value === 'obscured' ? 'obscured' : 'steady')}>
              <option value="steady">Steady</option><option value="obscured">Chest Obscured</option>
            </select>
          </label>}
        </section>

        <section className="equalization-instruments" aria-labelledby="equalization-title">
          <p className="manifest-kicker"><span /> 02 / PRESSURE CHAMBER</p>
          <h2 id="equalization-title">Equalizing for dive</h2>
          <div className="equalization-meter-heading"><span>SENSOR CALIBRATION</span><strong>{clock(snapshot.elapsedMs)} / 00:30</strong></div>
          <progress className="equalization-meter" aria-label="Sensor calibration progress"
            value={snapshot.progress * EQUALIZATION_TARGET_MS} max={EQUALIZATION_TARGET_MS} />
          <ol className="equalization-milestones">
            {MILESTONES.map(([label, phase], index) => <li key={phase} aria-current={activeStage === index ? 'step' : undefined}
              data-complete={activeStage === -1 || index < activeStage}>{label}</li>)}
          </ol>
          <ul className="equalization-checks">
            {checks.map(({ label, Icon, ok }) => <li key={label} data-ok={ok}>
              <Icon size={15} aria-hidden="true" /><span>{label}</span>
              {ok ? <Check size={15} aria-hidden="true" /> : <Circle size={11} aria-hidden="true" />}
              <span className="equalization-check-state">{ok ? 'Ready' : 'Waiting'}</span>
            </li>)}
          </ul>
          {lowLight && <p className="equalization-hint">Dim room detected — face a steady light, or try Low-Light Boost under Cam Enhance.</p>}
          <dl className="equalization-readouts">
            <div><dt><Activity size={15} aria-hidden="true" /> Live pulse</dt>
              <dd><strong>{number(snapshot.pulseBpm)}</strong> BPM <span>{number(snapshot.pulseConf)}% confidence</span></dd>
              <dd className="equalization-rest">Resting BPM: {snapshot.restingBpm ?? 'Pending'}
                {snapshot.restingBpm !== null && <Check size={13} aria-label="Locked" />}</dd></div>
            <div><dt><Waves size={15} aria-hidden="true" /> Live breathing</dt>
              <dd><strong>{number(snapshot.breathBpm)}</strong> RPM <span>{number(snapshot.breathConf)}% confidence</span></dd></div>
          </dl>
          {chestLow && <p className="equalization-hint">
            {snapshot.progress < 1 ? 'Chest confidence <45% — will enter PULSE + ACOUSTIC MODE cleanly at 00:30 if it stays low.'
              : 'Chest confidence <45% — ready to enter in PULSE + ACOUSTIC MODE.'}
          </p>}
          {snapshot.noPulseLockNotice && <p className="equalization-hint" role="status">{snapshot.noPulseLockNotice}</p>}
          {notice && <p className="equalization-hint" role="status">{notice}</p>}
          <div className="manifest-actions equalization-actions">
            <button className="manifest-begin" type="button" disabled={!snapshot.canLaunchEarly} onClick={onEnter}>
              Enter Dive ({full ? 'Full Telemetry' : 'Pulse + Acoustic'}) <ArrowRight size={16} aria-hidden="true" />
            </button>
            <button type="button" onClick={onAbort}><X size={15} aria-hidden="true" />
              {synthetic ? 'Reset Offline Preview' : 'Abort & Release Camera'}</button>
          </div>
        </section>
      </div>
    </div>
  </main>;
}

function previewFrame(elapsed: number, obscured: boolean): BiometricFrame {
  const framed = elapsed >= 1200;
  return {
    seq: elapsed, monoMs: elapsed, pulseBpm: framed ? 68 + Math.sin(elapsed / 1800) : null,
    pulseConf: framed ? 96 : 0, pulseStable: framed, ppgTrace: [],
    breathBpm: framed && !obscured ? 14 : null, breathConf: framed ? (obscured ? 28 : 91) : 0,
    breathStable: framed && !obscured, breathTrace: [], isTalking: false, isBlinking: false,
    earScore: framed ? 0.27 : null, opticalCode: framed ? 0 : 3,
    opticalHint: framed ? '' : 'CENTER FACE AND UPPER CHEST', sensorMode: 'IDLE',
  };
}

export function EqualizationPreview() {
  const [profile, setProfile] = useState<'steady' | 'obscured'>('steady');
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState(INITIAL_EQUALIZATION);
  const [entered, setEntered] = useState(false);
  const elapsed = useRef(0);
  useEffect(() => {
    if (entered) return;
    const tracker = new EqualizationTracker();
    const obscured = profile === 'obscured';
    for (let t = 0; t < elapsed.current; t += 250) tracker.update(previewFrame(t, obscured), false);
    const sync = () => setSnapshot(tracker.update(previewFrame(elapsed.current, obscured), false));
    sync();
    const timer = window.setInterval(() => {
      elapsed.current += 250;
      sync();
      if (elapsed.current >= EQUALIZATION_TARGET_MS) window.clearInterval(timer);
    }, 250);
    if (elapsed.current >= EQUALIZATION_TARGET_MS) window.clearInterval(timer);
    return () => window.clearInterval(timer);
  }, [entered, profile, revision]);

  if (entered) return <SonarConsole initialSector={1} onAbort={() => setEntered(false)} />;
  return <EqualizationScreen snapshot={snapshot} previewMode="synthetic" previewProfile={profile}
    onPreviewProfile={setProfile} onEnter={() => setEntered(true)} onAbort={() => {
      elapsed.current = 0;
      setRevision((previous) => previous + 1);
    }} />;
}
