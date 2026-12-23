import {
  AudioLines, ChevronRight, CircleHelp, Clock3, FileChartColumn, HeartPulse, Pause, Play, RotateCcw, ScanEye,
  SlidersHorizontal, Sun, Video, Volume2, VolumeX, Waves, X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Point } from '../engine/predatorAi';
import type { NormalizedSample, SensorNormalizer } from '../engine/sensorNormalizer';
import type { DiveSessionLog, SensorErrorEvent } from '../shared/contracts';
import { describeSensorError } from './consentHelpers';
import { DiveRecorder } from './diveRecorder';
import { FixtureDive, type Profile } from './fixtureDive';
import { HydrophoneAudio } from './hydrophoneAudio';
import { LiveDive, type DiveSession } from './liveDive';
import { MissionGuideTracker } from './missionGuide';
import { Oscilloscope } from './Oscilloscope';
import { AbyssalScene, isWebGLAvailable, type CameraMode } from './scene3d/AbyssalScene';
import { drawScope } from './scopes';
import { drawSonar, sonarScale } from './sonar';
import { TelemetryRail, type SteerKey } from './TelemetryRail';
import './console.css';

const SECTORS = ['THE SHELF', 'THE NARROWS', 'HADAL GATE'] as const;
const PROFILES: ReadonlyArray<readonly [Profile, string]> = [
  ['steady', 'Steady'], ['stress', 'High pulse'], ['degraded', 'Chest obscured'], ['stale', 'Signal lost'],
];
const MOTION_KEYS: Readonly<Partial<Record<string, SteerKey>>> = {
  KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D', ArrowUp: 'W', ArrowLeft: 'A', ArrowDown: 'S', ArrowRight: 'D',
};
const SONAR_AXES: Readonly<Record<SteerKey, Point>> = {
  W: { x: 0, y: -1 }, A: { x: -1, y: 0 }, S: { x: 0, y: 1 }, D: { x: 1, y: 0 },
};
const CHASE_AXES: Readonly<Record<SteerKey, Point>> = {
  W: { x: 1, y: 0 }, A: { x: 0, y: -1 }, S: { x: -1, y: 0 }, D: { x: 0, y: 1 },
};
const PROGRESS_STEPS = ['Steering', 'Sonar', 'Decoy', 'Extraction'];
const ATTESTATIONS = [
  { Icon: HeartPulse, label: 'Pulse', detail: '12s rPPG' },
  { Icon: Waves, label: 'Breath', detail: '30s chest' },
  { Icon: AudioLines, label: 'Voice', detail: 'Edge' },
  { Icon: ScanEye, label: 'Shutter', detail: 'Edge' },
] as const;
const OUTCOMES = {
  HULL_BREACH: ['HULL BREACH', 'Contact registered. Plot a new route.'],
  O2_DEPLETED: ['O₂ DEPLETED', 'Air supply exhausted. Start another dive.'],
  EXTRACTED: ['EXTRACTION COMPLETE', 'Beacon reached. Vessel recovered.'],
  ABORTED: ['DIVE ABORTED', 'Vessel recovered.'],
} as const;

type Surface = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; w: number; h: number };

function surface(canvas: HTMLCanvasElement | null): Surface | null {
  const ctx = canvas?.getContext('2d');
  return canvas && ctx ? { canvas, ctx, w: 0, h: 0 } : null;
}

function timer(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function SyntheticPreview() {
  return (
    <div className="hb-synthetic" aria-label="Simulated optical preview">
      <span><i /> SIMULATED</span>
      <svg viewBox="0 0 120 90" aria-hidden="true">
        <path className="hb-preview-grid" d="M0 30h120M0 60h120M30 0v90M60 0v90M90 0v90" />
        <path d="M17 19v-8h10m66 0h10v8m0 53v8H93m-66 0H17v-8
          M31 82q1-12 14-15l8-3v-8m14 0v8l8 3q13 3 14 15
          M60 16c-12 0-17 7-17 21s6 21 17 25c11-4 17-11 17-25S72 16 60 16Z
          m-17 20 17 5 17-5m-17-20v45m-13-14 13 4 13-4m-20 17 7 9 7-9" />
        <path d="M49 34h5m12 0h5m-15 13h8m-23 8h38" strokeDasharray="2 3" />
      </svg>
    </div>
  );
}

export interface SonarConsoleProps {
  mode?: 'fixture' | 'live';
  initialSector?: 1 | 2;
  liveVideoRef?: RefObject<HTMLVideoElement | null>;
  liveStream?: MediaStream | null;
  initialSensor?: SensorNormalizer;
  initialSample?: NormalizedSample | null;
  onAbort?: () => void;
  onComplete?: (log: DiveSessionLog) => void;
  onTerminal?: () => void;
}

export function SonarConsole({ mode = 'fixture', initialSector = 2, ...props }: SonarConsoleProps) {
  return <ConsoleSession key={`${mode}:${initialSector}`} mode={mode} initialSector={initialSector}
    {...props} />;
}

function ConsoleSession({
  mode, initialSector, liveVideoRef, liveStream, initialSensor, initialSample, onAbort, onComplete, onTerminal,
}: SonarConsoleProps & { mode: 'fixture' | 'live'; initialSector: 1 | 2 }) {
  const live = mode === 'live';
  const canPreview = !live || !!liveVideoRef || !!liveStream;
  const [initial] = useState<DiveSession>(() => live
    ? new LiveDive(initialSector, initialSensor, initialSample) : new FixtureDive(initialSector));
  const [view, setView] = useState(() => initial.tick(0, { x: 0, y: 0 }));
  const [paused, setPaused] = useState(false);
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState(false);
  const [muted, setMuted] = useState(true);
  const [bright, setBright] = useState(false);
  const [profile, setProfile] = useState<Profile>('steady');
  const [reduced, setReduced] = useState(false);
  const [systemReduced, setSystemReduced] = useState(false);
  const [sensorError, setSensorError] = useState<SensorErrorEvent | null>(null);
  const [fps, setFps] = useState(0);
  const [webglSupported] = useState(isWebGLAvailable);
  const [use3D, setUse3D] = useState(webglSupported);
  const [webglFailed, setWebglFailed] = useState(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('chase');
  const [guideVisible, setGuideVisible] = useState(true);
  const [manual, setManual] = useState(false);
  const [guideTracker] = useState(() => new MissionGuideTracker(view.dive.player.x));
  const [guide, setGuide] = useState(() => guideTracker.update(view.dive, live));
  const [initialRecorder] = useState(() => new DiveRecorder());
  const recorder = useRef(initialRecorder);
  const simulation = useRef(initial);
  const sensorFailed = useRef(false);
  const recoverableNotice = useRef(false);
  const latest = useRef(view);
  const settingsOpen = useRef(false);
  const fpsRef = useRef(0);
  const motion = useRef({ system: false, manual: false });
  const keys = useRef(new Map<string, SteerKey>());
  const shiftHeld = useRef(false);
  const touches = useRef(new Map<number, SteerKey>());
  const tap = useRef<{ key: SteerKey; until: number } | null>(null);
  const audio = useRef<HydrophoneAudio | null>(null);
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const webglCanvas = useRef<HTMLCanvasElement>(null);
  const scene3d = useRef<AbyssalScene | null>(null);
  const cameraModeRef = useRef<CameraMode>('chase');
  const chartWrap = useRef<HTMLElement>(null);
  const manualDialog = useRef<HTMLDialogElement>(null);
  const manualButton = useRef<HTMLButtonElement>(null);
  const manualOpen = useRef(false);
  const resumeAfterManual = useRef(false);
  const pulseCanvas = useRef<HTMLCanvasElement>(null);
  const breathCanvas = useRef<HTMLCanvasElement>(null);
  const settingsWrap = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const profileSelect = useRef<HTMLSelectElement>(null);
  const ownVideoRef = useRef<HTMLVideoElement>(null);
  const pipVideoRef = liveVideoRef ?? ownVideoRef;

  const clearSteering = useCallback(() => {
    keys.current.clear();
    touches.current.clear();
    tap.current = null;
    shiftHeld.current = false;
  }, []);

  const changeSettings = useCallback((next: boolean, restoreFocus = false) => {
    settingsOpen.current = next;
    setSettings(next);
    if (next) setFps(fpsRef.current);
    clearSteering();
    if (restoreFocus) settingsButton.current?.focus();
  }, [clearSteering]);

  const changePause = useCallback((next: boolean) => {
    if (latest.current.dive.outcome || (sensorFailed.current && !next)) return;
    simulation.current.paused = next;
    if (next) {
      const { sector, predator } = latest.current.dive;
      audio.current?.update({
        nowMs: 0, pulseBpm: null, deltaBpm: null, sector, predatorState: predator.state, predatorDist: Infinity, active: false,
      });
    }
    clearSteering();
    setPaused(next);
  }, [clearSteering]);

  const changeManual = useCallback((open: boolean) => {
    if (manualOpen.current === open) return;
    manualOpen.current = open;
    if (open) {
      resumeAfterManual.current = !simulation.current.paused;
      changeSettings(false);
      changePause(true);
    } else {
      if (resumeAfterManual.current && !document.hidden) changePause(false);
      resumeAfterManual.current = false;
    }
    clearSteering();
    setManual(open);
  }, [changePause, changeSettings, clearSteering]);

  const toggleCamera = useCallback(() => {
    if (!scene3d.current) return;
    const next = cameraModeRef.current === 'chase' ? 'cockpit' : 'chase';
    cameraModeRef.current = next;
    scene3d.current.setCameraMode(next);
    setCameraMode(next);
  }, []);

  const fallbackToSonar = useCallback(() => {
    scene3d.current = null;
    clearSteering();
    setWebglFailed(true);
    setUse3D(false);
  }, [clearSteering]);

  const toggleAudio = useCallback(() => {
    const player = audio.current;
    if (!player) return;
    player.setMuted(!player.isMuted());
    setMuted(player.isMuted());
  }, []);

  const ping = useCallback(() => {
    if (latest.current.dive.status !== 'ACTIVE_DIVE') return;
    simulation.current.ping();
  }, []);

  const whisper = useCallback(() => {
    if (latest.current.dive.status === 'ACTIVE_DIVE') simulation.current.whisper();
  }, []);

  const togglePreview = useCallback(() => { if (canPreview) setPreview((open) => !open); }, [canPreview]);

  function restart(sector: 1 | 2) {
    const next = live ? new LiveDive(sector) : new FixtureDive(sector);
    simulation.current = next;
    latest.current = next.tick(0, { x: 0, y: 0 });
    recorder.current = new DiveRecorder();
    recorder.current.record(latest.current);
    guideTracker.reset(latest.current.dive.player.x);
    setGuide(guideTracker.update(latest.current.dive, live));
    setGuideVisible(true);
    setView(latest.current);
    setProfile('steady');
    sensorFailed.current = false;
    recoverableNotice.current = false;
    setSensorError(null);
    changePause(false);
    changeSettings(false, settingsOpen.current);
  }

  function finishDive() {
    if (!onComplete) return;
    simulation.current.paused = true;
    clearSteering();
    onComplete(recorder.current.finalize(latest.current.dive.outcome ?? 'ABORTED'));
  }

  useEffect(() => {
    if (settings && !live) profileSelect.current?.focus();
  }, [settings, live]);

  useEffect(() => {
    if (!manual) return;
    const dialog = manualDialog.current;
    if (!dialog) return;
    dialog.showModal();
    return () => {
      dialog.close();
      manualButton.current?.focus();
    };
  }, [manual]);

  useEffect(() => {
    const canvas = webglCanvas.current;
    if (!use3D || !canvas) return;
    let scene: AbyssalScene;
    try {
      const { width, height } = canvas.getBoundingClientRect();
      scene = new AbyssalScene({ canvas, width, height, dpr: window.devicePixelRatio });
      scene.setCameraMode(cameraModeRef.current);
    } catch {
      fallbackToSonar();
      return;
    }
    scene3d.current = scene;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) scene.resize(entry.contentRect.width, entry.contentRect.height, window.devicePixelRatio);
    });
    observer.observe(canvas);
    canvas.addEventListener('webglcontextlost', fallbackToSonar);
    return () => {
      canvas.removeEventListener('webglcontextlost', fallbackToSonar);
      observer.disconnect();
      if (scene3d.current === scene) scene3d.current = null;
      scene.dispose();
    };
  }, [fallbackToSonar, use3D]);

  useEffect(() => {
    const video = pipVideoRef.current;
    if (!live || !preview || !video || !liveStream) return;
    video.srcObject = liveStream;
    return () => { if (video.srcObject === liveStream) video.srcObject = null; };
  }, [live, preview, pipVideoRef, liveStream]);

  useEffect(() => {
    if (!live) return;
    const ipc = window.hullbeat;
    if (!ipc) return;
    const offFrame = ipc.onBiometricFrame((frame) => {
      if (sensorFailed.current) return;
      if (simulation.current instanceof LiveDive) simulation.current.pushFrame(frame);
      if (recoverableNotice.current) {
        recoverableNotice.current = false;
        setSensorError(null);
      }
    });
    const offError = ipc.onSensorError((error) => {
      if (sensorFailed.current) return;
      setSensorError(error);
      recoverableNotice.current = error.recoverable;
      if (!error.recoverable) {
        sensorFailed.current = true;
        changePause(true);
      }
    });
    return () => { offFrame(); offError(); };
  }, [changePause, live]);

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      motion.current.system = media.matches;
      setSystemReduced(media.matches);
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (manualOpen.current) return;
      if (event.code === 'Escape') {
        event.preventDefault();
        if (event.repeat) return;
        if (settingsOpen.current) changeSettings(false, true);
        else changePause(!simulation.current.paused);
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])')) return;
      if (event.code === 'KeyH' || event.key === '?') {
        event.preventDefault();
        if (!event.repeat) changeManual(true);
        return;
      }
      if (settingsOpen.current) return;
      shiftHeld.current = event.key === 'Shift' || event.shiftKey;
      const direction = MOTION_KEYS[event.code];
      if (direction) {
        event.preventDefault();
        if (!event.repeat && !simulation.current.paused) keys.current.set(event.code, direction);
        return;
      }
      if (event.code === 'Space' && target instanceof HTMLElement && target.closest('button')) return;
      if (event.code === 'Space') event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'Space') ping();
      else if (event.code === 'KeyF') whisper();
      else if (event.code === 'KeyM') toggleAudio();
      else if (event.code === 'KeyP') togglePreview();
      else if (event.code === 'KeyV') toggleCamera();
    }
    function keyup(event: KeyboardEvent) {
      keys.current.delete(event.code);
      if (!event.shiftKey) shiftHeld.current = false;
    }
    function visibility() { if (document.hidden) changePause(true); }
    function outside(event: globalThis.PointerEvent) {
      if (settingsOpen.current && event.target instanceof Node && !settingsWrap.current?.contains(event.target)) {
        changeSettings(false);
      }
    }
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', clearSteering);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', clearSteering);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('pointerdown', outside);
      clearSteering();
    };
  }, [changeManual, changePause, changeSettings, clearSteering, ping, toggleAudio, toggleCamera, togglePreview, whisper]);

  useEffect(() => {
    const sound = new HydrophoneAudio();
    audio.current = sound;
    const chart = surface(mapCanvas.current);
    const pulse = surface(pulseCanvas.current);
    const breath = surface(breathCanvas.current);
    const surfaces = [chart, pulse, breath];
    let dirty = true;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    function resize(layer: Surface, w: number, h: number) {
      layer.w = w;
      layer.h = h;
      layer.canvas.width = Math.max(1, Math.round(w * dpr));
      layer.canvas.height = Math.max(1, Math.round(h * dpr));
      layer.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (layer === chart) chartWrap.current?.style.setProperty('--scale-line', `${100 * sonarScale(w, h)}px`);
      dirty = true;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const layer = surfaces.find((item) => item?.canvas === entry.target);
        if (layer) resize(layer, entry.contentRect.width, entry.contentRect.height);
      }
    });
    for (const layer of surfaces) if (layer) observer.observe(layer.canvas);
    let animation = 0;
    let previousTime: number | null = null;
    let reactTime = -Infinity;
    let fpsTime: number | null = null;
    const renders: number[] = [];
    let painted: typeof latest.current | null = null;
    let lastMotion = false;
    function paint(time: number) {
      const nextDpr = Math.min(2, window.devicePixelRatio || 1);
      if (nextDpr !== dpr) {
        dpr = nextDpr;
        for (const layer of surfaces) if (layer) resize(layer, layer.w, layer.h);
        const dimensions = webglCanvas.current?.getBoundingClientRect();
        if (dimensions) scene3d.current?.resize(dimensions.width, dimensions.height, dpr);
      }
      const before = latest.current;
      let x = 0;
      let y = 0;
      const held = new Set([...keys.current.values(), ...touches.current.values()]);
      if (tap.current && time < tap.current.until) held.add(tap.current.key);
      const axes = scene3d.current ? CHASE_AXES : SONAR_AXES;
      for (const direction of held) {
        x += axes[direction].x;
        y += axes[direction].y;
      }
      const elapsed = previousTime === null ? 0 : time - previousTime;
      previousTime = time;
      const next = simulation.current.tick(live ? elapsed : Math.min(100, elapsed), { x, y }, shiftHeld.current);
      latest.current = next;
      if (next !== before || elapsed === 0) recorder.current.record(next);
      sound.update({
        nowMs: time,
        pulseBpm: next.frame.pulseBpm,
        deltaBpm: next.deltaBpm,
        sector: next.dive.sector,
        predatorState: next.dive.predator.state,
        predatorDist: Math.hypot(next.dive.player.x - next.dive.predator.x, next.dive.player.y - next.dive.predator.y),
        active: !simulation.current.paused && next.dive.status === 'ACTIVE_DIVE' && (!live || next.dive.lastSampleMs !== null),
      });
      if (next.dive.pingUntilMs > before.dive.pingUntilMs) sound.triggerPing();
      if (next.dive.echo && next.dive.echo !== before.dive.echo) sound.triggerCabinNoise();
      if (next.dive.hull < before.dive.hull) sound.triggerHullImpact();
      if (next.dive.lastPickupMs > before.dive.lastPickupMs) sound.triggerOxygenPickup();
      if (before.dive.outcome === null && next.dive.outcome !== null) {
        sound.triggerOutcome(next.dive.outcome);
        onTerminal?.();
      }
      const still = motion.current.manual || motion.current.system;
      let drewFrame = false;
      if (scene3d.current) {
        try {
          scene3d.current.render(next, still);
          drewFrame = true;
        } catch {
          fallbackToSonar();
        }
      }
      if (dirty || painted !== next || still !== lastMotion) {
        const stale = next.dive.status === 'SENSOR_STALE';
        if (chart && chart.w > 0 && chart.h > 0) {
          drawSonar(chart.ctx, chart.w, chart.h, next, still);
          drewFrame = true;
        }
        if (pulse) drawScope(pulse.ctx, pulse.w, pulse.h, next.frame.ppgTrace, 'pulse', stale);
        if (breath) drawScope(breath.ctx, breath.w, breath.h, next.frame.breathTrace, 'breath',
          stale || next.frame.breathConf < 45 || next.dive.respiratoryLockPaused);
        dirty = false;
        painted = next;
        lastMotion = still;
      }
      if (drewFrame) renders.push(time);
      while (renders[0] !== undefined && renders[0] <= time - 1000) renders.shift();
      fpsRef.current = renders.length;
      fpsTime ??= time;
      if (time - fpsTime >= 1000) {
        setFps(fpsRef.current);
        fpsTime = time;
      }
      if (time - reactTime >= 100 || next.dive.status !== before.dive.status) {
        reactTime = time;
        const mission = guideTracker.update(next.dive, live);
        setGuide((previous) => previous.completed.every((done, index) => done === mission.completed[index]) ? previous : mission);
        setView(next);
      }
      animation = requestAnimationFrame(paint);
    }
    animation = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(animation);
      observer.disconnect();
      audio.current = null;
      sound.dispose();
    };
  }, [fallbackToSonar, guideTracker, live, onTerminal]);

  const { dive } = view;
  const title = SECTORS[dive.sector - 1];
  const lost = dive.status === 'SENSOR_STALE';
  const stress = Math.max(dive.predator.state === 'HUNT' ? 0.62 : 0, Math.min(0.85, ((view.deltaBpm ?? 0) - 10) / 25));
  const mineFlash = Math.min(1, Math.max(0, (dive.hullFlashUntilMs - dive.elapsedMs) / 1200));
  const pickupAge = dive.elapsedMs - dive.lastPickupMs;
  const pickup = dive.lastPickupMs > 0 && pickupAge < 1400;
  const fatalError = sensorError && !sensorError.recoverable ? describeSensorError(sensorError.code) : null;
  const outcome = dive.outcome ? OUTCOMES[dive.outcome] : null;
  const status = fatalError ? [fatalError.title, fatalError.action] : outcome ?? (lost ? ['SIGNAL LOST', live ? 'Dive held while awaiting fresh telemetry.'
    : 'Dive held. Restore a signal profile in Settings.']
    : paused ? ['DIVE PAUSED', 'Navigation and sensors are on hold.'] : null);

  return (
    <main className={`console-shell${bright ? ' console-bright' : ''}`}>
      <span className="hb-bezel-mark" aria-hidden="true">HB–02 &nbsp;/&nbsp; DEEP FIELD INSTRUMENTS</span>
      <span className="hb-bezel-slits" aria-hidden="true" />
      <i className="hb-screw hb-screw-nw" aria-hidden="true" /><i className="hb-screw hb-screw-ne" aria-hidden="true" />
      <i className="hb-screw hb-screw-sw" aria-hidden="true" /><i className="hb-screw hb-screw-se" aria-hidden="true" />
      <div className="console-screen">
        <header className="hb-header">
          <div className="hb-brand">
            <svg className="hb-emblem" viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="20" cy="20" r="17.5" />
              <circle className="hb-emblem-ring" cx="20" cy="20" r="11" />
              <path d="M5 21h8l3-6 4 12 4-14 3 8h8M20 2v5m0 26v5M2 20h5m26 0h5M20 20l10-10" />
            </svg>
            <h1>HULLBEAT</h1>
            <span className={`hb-fixture${live ? ' hb-live' : ''}`}
              title={live ? 'Live IPC' : 'Synthetic signals · camera off'}><i />{live ? 'LIVE' : 'FIXTURE'}</span>
          </div>
          <div className="hb-attribution" aria-label={live ? 'Live signal sources' : 'Synthetic signal sources'}>
            {ATTESTATIONS.map(({ Icon, label, detail }) => (
              <div key={label}><Icon size={16} aria-hidden="true" /><span><b>{label}</b><small>{detail}</small></span></div>
            ))}
          </div>
          <div className="hb-toolbar">
            <button type="button" className="hb-icon" aria-label={paused ? 'Resume dive' : 'Pause dive'}
              title={paused ? 'Resume dive [Esc]' : 'Pause dive [Esc]'} disabled={!!outcome || !!fatalError}
              onClick={() => changePause(!simulation.current.paused)}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>
            <button type="button" className="hb-icon" aria-label={muted ? 'Unmute' : 'Mute'}
              title={muted ? 'Unmute [M]' : 'Mute [M]'} onClick={toggleAudio}>{muted ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
            <button type="button" className="hb-icon" aria-label="Bright bezel" aria-pressed={bright} title="Bright bezel"
              onClick={() => setBright((on) => !on)}><Sun size={17} /></button>
            <button type="button" className="hb-icon" ref={manualButton} aria-label="Field manual" aria-haspopup="dialog"
              title="Field manual [H or ?]" onClick={() => changeManual(true)}><CircleHelp size={17} /></button>
            <div className="hb-settings-wrap" ref={settingsWrap}>
              <button type="button" className="hb-icon" ref={settingsButton} aria-label="Settings" aria-expanded={settings}
                aria-controls="hb-settings" title="Settings" onClick={() => changeSettings(!settings)}><SlidersHorizontal size={17} /></button>
              {settings && <section className="hb-settings" id="hb-settings" aria-label="Console settings">
                <div className="hb-settings-title"><h2>Console settings</h2>
                  <button type="button" className="hb-icon" aria-label="Close settings" onClick={() => changeSettings(false, true)}><X size={16} /></button>
                </div>
                {!live && <>
                  <label htmlFor="hb-profile">Signal profile</label>
                  <select id="hb-profile" ref={profileSelect} value={profile} onChange={(event) => {
                    const next = event.currentTarget.value as Profile;
                    if (simulation.current instanceof FixtureDive) simulation.current.profile = next;
                    setProfile(next);
                  }}>
                    {PROFILES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </>}
                <label className="hb-motion"><input type="checkbox" checked={reduced || systemReduced} disabled={systemReduced}
                  onChange={(event) => { motion.current.manual = event.currentTarget.checked; setReduced(event.currentTarget.checked); }} />
                  {systemReduced ? 'Reduced motion (system)' : 'Reduced motion'}</label>
                <label className="hb-motion"><input type="checkbox" checked={use3D} disabled={!webglSupported}
                  onChange={(event) => {
                    clearSteering();
                    setWebglFailed(false);
                    setUse3D(event.currentTarget.checked);
                  }} /> 3D Abyssal View</label>
                {(!webglSupported || webglFailed) && <p role="status">WebGL unavailable. Using 2D sonar.</p>}
                <div className="hb-settings-actions">
                  {!live && <>
                    <button type="button" onClick={() => restart(1)}><Play size={15} /> Start full dive</button>
                    <button type="button" onClick={() => restart(2)}><RotateCcw size={15} /> Reset preview</button>
                  </>}
                  {onComplete && <button type="button" onClick={finishDive}>
                    <FileChartColumn size={15} /> {outcome ? 'View Strip Chart Debrief' : 'Finish & Debrief'}
                  </button>}
                  {onAbort && (!live || !onComplete) && <button type="button" onClick={onAbort}>
                    <X size={15} /> {live ? 'End live dive' : 'Return to consent'}
                  </button>}
                </div>
                <p>Render: {fps} FPS · {live ? 'Live IPC' : 'Fixture (camera off)'}</p>
              </section>}
            </div>
          </div>
        </header>

        <section className={`hb-chart${use3D ? ' hb-chart-3d' : ''}`} ref={chartWrap}
          aria-label={use3D ? 'Abyssal viewport and sonar radar' : 'Tactical sonar chart'}>
          {use3D && <canvas ref={webglCanvas} className="hb-webgl-canvas" aria-hidden="true" />}
          <div className={`hb-map-layer${use3D ? ' hb-minimap' : ''}`}>
            {use3D && <span className="hb-minimap-label">SONAR RADAR</span>}
            <canvas ref={mapCanvas} aria-hidden="true" />
          </div>
          <div className="hb-vignette-stress" style={{ opacity: stress }} aria-hidden="true" />
          <div className="hb-vignette-hit" style={{ opacity: mineFlash }} aria-hidden="true" />
          <div className="hb-vignette-pickup" style={{ opacity: pickup ? 1 - pickupAge / 1400 : 0 }} aria-hidden="true" />
          <div className="hb-chart-heading">
            <span>SECTOR 0{dive.sector} / 03</span>
            <h2>{title}</h2>
            <div className="hb-progress" aria-hidden="true">{SECTORS.map((sector, i) => <i key={sector} data-filled={i < dive.sector} />)}</div>
          </div>
          <div className="hb-clock" title="Elapsed dive time"><Clock3 size={15} aria-hidden="true" />{timer(dive.elapsedMs)}</div>
          {use3D && <button type="button" className="hb-camera-pill" aria-label={`Switch to ${cameraMode === 'chase' ? 'cockpit' : 'third-person'} camera`}
            onClick={toggleCamera}><Video size={13} aria-hidden="true" />{cameraMode === 'chase' ? '3RD PERSON [V]' : 'COCKPIT [V]'}</button>}
          <div className="hb-guide-dock">
            {guideVisible && !status && <div className="hb-guide-bar">
              <div className="hb-guide-copy" aria-live="polite">
                <strong>{guide.allComplete ? 'MISSION COMPLETE' : `[${guide.badge}] ${guide.title}`}</strong>
                {!guide.allComplete && <p>{guide.instruction}</p>}
              </div>
              <div className="hb-guide-steps" aria-label={`${guide.completed.filter(Boolean).length} of 4 steps complete`}>
                {PROGRESS_STEPS.map((step, i) => <i key={step} data-done={guide.completed[i]} aria-hidden="true" />)}
              </div>
              <button type="button" className="hb-guide-close" aria-label="Dismiss mission guide"
                onClick={() => { setGuideVisible(false); manualButton.current?.focus(); }}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>}
            <div className="hb-viewport-status" aria-live="polite">
              {dive.boosting && !status && <span>FLANK BOOST</span>}
              {dive.inThermalPlume && !status && <span className="hb-thermal-pill">THERMAL MASK · -50% NOISE</span>}
              {pickup && <span className="hb-pickup-pill">+25% O₂</span>}
            </div>
          </div>
          {!use3D && <div className="hb-scale" aria-hidden="true"><i />100 m</div>}
          <div className="hb-extraction"><span>EXTRACTION</span><ChevronRight size={14} aria-hidden="true" />
            {Math.round(3000 - dive.player.x).toLocaleString('en-US')} m</div>
          {preview && (live ? canPreview && <div className="hb-synthetic hb-live-pip" aria-label="Live optical preview">
            <span><i /> LIVE PIP</span>
            <video ref={pipVideoRef} className="hb-pip-video" muted playsInline autoPlay />
          </div> : <SyntheticPreview />)}
          {sensorError?.recoverable && <p className="hb-sensor-banner" role="status">{sensorError.message || sensorError.code}</p>}
          {status && <div className="hb-overlay">
            <div className="hb-overlay-content" role={fatalError ? 'alert' : undefined}>
              <span>{fatalError || lost ? 'SENSOR INTERRUPT' : outcome ? 'DIVE REPORT' : 'COMMAND HOLD'}</span>
              <h3>{status[0]}</h3>
              <p>{status[1]}</p>
              {fatalError ? onAbort && <button type="button" onClick={onAbort}><X size={16} /> End live dive</button>
                : outcome ? <>
                  {onComplete && <button type="button" onClick={finishDive}><FileChartColumn size={16} /> View Strip Chart Debrief</button>}
                  {!live && <button type="button" onClick={() => restart(1)}><RotateCcw size={16} /> Dive again</button>}
                  {live && !onComplete && (onAbort
                    ? <button type="button" onClick={onAbort}><X size={16} /> End live dive</button>
                    : <button type="button" onClick={() => restart(1)}><RotateCcw size={16} /> Dive again</button>)}
                </>
                : lost ? <button type="button" onClick={() => changeSettings(true)}><SlidersHorizontal size={16} /> Settings</button>
                  : <button type="button" onClick={() => changePause(false)}><Play size={16} /> Resume dive</button>}
            </div>
          </div>}
        </section>

        <TelemetryRail view={view} preview={preview} use3D={use3D} controlsDisabled={paused || lost || !!outcome || !!fatalError}
          onPing={ping} onWhisper={whisper} onPreview={togglePreview} onCamera={toggleCamera}
          onHold={(id, key) => touches.current.set(id, key)} onRelease={(id) => touches.current.delete(id)}
          onTap={(key) => { tap.current = { key, until: performance.now() + 130 }; }} />
        <footer className="hb-scopes" aria-label="Biometric oscilloscopes">
          <Oscilloscope kind="pulse" view={view} canvasRef={pulseCanvas} />
          <Oscilloscope kind="breath" view={view} canvasRef={breathCanvas} />
        </footer>
      </div>
      {manual && <dialog ref={manualDialog} className="hb-manual-modal" aria-labelledby="hb-manual-title"
        onCancel={(event) => { event.preventDefault(); changeManual(false); }}>
        <header>
          <div><span>HB–02 / OPERATOR NOTES</span><h2 id="hb-manual-title">Field Manual</h2></div>
          <button type="button" aria-label="Close field manual" onClick={() => changeManual(false)}><X size={19} aria-hidden="true" /></button>
        </header>
        <div className="hb-manual-content">
          <section aria-labelledby="hb-manual-controls">
            <h3 id="hb-manual-controls">Controls</h3>
            <dl>
              <dt>WASD / Arrows</dt><dd>Steer. In 3D, W/↑ moves forward. In 2D sonar, D/→ moves forward.</dd>
              <dt>SHIFT</dt><dd>Flank Boost. Move faster at the cost of more noise and O₂.</dd>
              <dt>SPACE / Eye shutter</dt><dd>Active Sonar. In live mode, close your eyes for 0.5s to ping.</dd>
              <dt>F / Whisper</dt><dd>Drop a Decoy Echo. Press F in fixture mode; whisper aloud in live mode.</dd>
              <dt>V / P</dt><dd>Switch chase/cockpit views in 3D or toggle the sensor preview (PIP).</dd>
              <dt>M / Esc</dt><dd>Toggle audio or pause the dive.</dd>
            </dl>
          </section>
          <section aria-labelledby="hb-manual-world">
            <h3 id="hb-manual-world">Hazards &amp; pickups</h3>
            <dl>
              <dt>Tethered sea mines</dt><dd>Cost one hull plate. Use sonar to spot them.</dd>
              <dt>Cyan O₂ vents</dt><dd>Refill up to 25% of the tank once when you pass through.</dd>
              <dt>Amber thermal plumes</dt><dd>Cut the acoustic ring by 50%, down to a minimum of 18 m.</dd>
              <dt>Anglerfish Leviathan</dt><dd>Hunts loud submarines and investigates whispers.</dd>
            </dl>
          </section>
          <section aria-labelledby="hb-manual-biometrics">
            <h3 id="hb-manual-biometrics">Biometric rules</h3>
            <p>Pulse above your resting BPM expands the acoustic ring. Calm breathing stabilizes ballast. Whispering drops a decoy, but it also briefly makes your submarine louder.</p>
          </section>
        </div>
        <footer><button type="button" onClick={() => { setGuideVisible(true); changeManual(false); }}>Show mission guide</button></footer>
      </dialog>}
    </main>
  );
}
