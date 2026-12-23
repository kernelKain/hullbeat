import {
  AudioLines, ChevronRight, CircleHelp, Clock3, FileChartColumn, HeartPulse, Pause, Play, RotateCcw, ScanEye,
  SlidersHorizontal, Video, Volume2, VolumeX, Waves, X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { DEAD_SILENT_CHARGE_MS, DEAD_SILENT_WINDOW_MS } from '../engine/biometricGameplay';
import { CAMPAIGN_LEVELS, type LevelId } from '../engine/campaign';
import { PULSE_AGGRO_THRESHOLD, type Point } from '../engine/predatorAi';
import { ScareDirector, type ScareSnapshot } from '../engine/scareDirector';
import type { NormalizedSample, SensorNormalizer } from '../engine/sensorNormalizer';
import { MAX_ALTITUDE, MIN_ALTITUDE } from '../engine/stealthEngine';
import type { DiveSessionLog, SensorErrorEvent } from '../shared/contracts';
import { diveCallouts, VOICE_LINES, type VoiceId } from './audioAssets';
import { previewCssFilter, type CameraLightStats, type CameraPreset } from './cameraOptimizer';
import { CameraSignalReadout } from './CameraSignalReadout';
import { describeSensorError } from './consentHelpers';
import { DiveRecorder } from './diveRecorder';
import { FixtureDive, type Profile } from './fixtureDive';
import { HydrophoneAudio } from './hydrophoneAudio';
import { junctionReadout } from './junctionCompass';
import { LiveDive, type DiveSession } from './liveDive';
import { MissionGuideTracker } from './missionGuide';
import { Oscilloscope } from './Oscilloscope';
import { AbyssalScene, isWebGLAvailable, type CameraMode } from './scene3d/AbyssalScene';
import { SignalImpactRibbon } from './SignalImpactRibbon';
import { drawScope } from './scopes';
import { drawSonar, sonarScale } from './sonar';
import { TelemetryRail, type SteerKey } from './TelemetryRail';
import './console.css';

const SECTORS = ['THE SHELF', 'THE NARROWS', 'HADAL GATE'] as const;
const PROFILES: ReadonlyArray<readonly [Profile, string]> = [
  ['steady', 'Steady'], ['stress', 'High pulse'], ['degraded', 'Chest obscured'], ['stale', 'Signal lost'],
];
const MOTION_KEYS: Readonly<Partial<Record<string, SteerKey>>> = {
  KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D', ArrowLeft: 'A', ArrowRight: 'D',
  ArrowUp: 'R', KeyR: 'R', ArrowDown: 'C', KeyC: 'C',
};
const PILOT_AXES: Readonly<Partial<Record<SteerKey, Point>>> = {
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
    <div className="hb-synthetic-body" aria-label="Simulated optical preview">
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

function CockpitDomeOverlay() {
  return (
    <svg className="hb-cockpit-dome" viewBox="0 0 1000 620" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <radialGradient id="hb-dome-edge" cx="50%" cy="50%" r="58%">
          <stop offset="66%" stopColor="#030d0a" stopOpacity="0" />
          <stop offset="88%" stopColor="#061410" stopOpacity="0.62" />
          <stop offset="100%" stopColor="#030a08" stopOpacity="0.95" />
        </radialGradient>
      </defs>
      <rect width="1000" height="620" fill="url(#hb-dome-edge)" />
      <path d="M0 0h1000v52C820 18 180 18 0 52Z" fill="#091612d8" />
      <path d="M0 620h1000v-48C820 602 180 602 0 572Z" fill="#091612d8" />
      <path d="M0 52C180 18 820 18 1000 52" fill="none" stroke="#477a6690" strokeWidth="2.5" />
      <path d="M0 572C180 602 820 602 1000 572" fill="none" stroke="#477a6680" strokeWidth="2" />
      <path d="M18 0Q64 310 18 620M982 0Q936 310 982 620" fill="none" stroke="#2d544675" strokeWidth="8" />
      {[120, 290, 500, 710, 880].map((rx) => (
        <g key={rx} fill="#769d8a90">
          <circle cx={rx} cy={22} r="3" />
          <circle cx={rx} cy={598} r="3" />
        </g>
      ))}
      <g className="hb-reticle" stroke="#8ffad095" fill="none" strokeWidth="1.2">
        <circle cx="500" cy="310" r="26" strokeDasharray="6 6" />
        <path d="M462 310h22m32 0h22M500 274v18m0 36v18" />
        <circle cx="500" cy="310" r="2.2" fill="#9cfad4" stroke="none" />
      </g>
    </svg>
  );
}

function GlassCracksOverlay({ hull, reduced }: { hull: number; reduced: boolean }) {
  if (hull > 2) return null;
  const critical = hull <= 1;
  return (
    <svg className={`hb-glass-cracks${critical ? ' hb-cracks-critical' : ''}${reduced ? ' hb-cracks-static' : ''}`}
      viewBox="0 0 1000 620" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="#d8fff1" strokeLinecap="round">
        <path strokeWidth="1.6" strokeOpacity="0.58"
          d="M998 46 L928 84 L890 128 L836 146 M928 84 L908 38 M890 128 L934 166" />
        {critical && (
          <>
            <path strokeWidth="2.1" strokeOpacity="0.82"
              d="M2 520 L68 486 L124 440 L176 456 M68 486 L96 548 M124 440 L102 388 L142 356" />
            <path strokeWidth="1.4" strokeOpacity="0.7"
              d="M998 560 L922 508 L862 496 M922 508 L948 456" />
            <path strokeWidth="1.3" strokeOpacity="0.65"
              d="M6 74 L74 114 L126 106 M74 114 L52 162" />
          </>
        )}
      </g>
    </svg>
  );
}

export interface SonarConsoleProps {
  mode?: 'fixture' | 'live';
  initialSector?: 1 | 2;
  levelId?: LevelId;
  liveVideoRef?: RefObject<HTMLVideoElement | null>;
  liveStream?: MediaStream | null;
  cameraPreset?: CameraPreset;
  lightStats?: CameraLightStats | null;
  onCameraPresetChange?: (preset: CameraPreset) => void;
  initialSensor?: SensorNormalizer;
  initialSample?: NormalizedSample | null;
  onAbort?: () => void;
  onComplete?: (log: DiveSessionLog) => void;
  onTerminal?: () => void;
}

export function SonarConsole({ mode = 'fixture', initialSector = 2, levelId, ...props }: SonarConsoleProps) {
  return <ConsoleSession key={`${mode}:${initialSector}:${levelId ?? 0}`} mode={mode} initialSector={initialSector} levelId={levelId}
    {...props} />;
}

function ConsoleSession({
  mode, initialSector, levelId, liveVideoRef, liveStream, cameraPreset = 'auto', lightStats = null, onCameraPresetChange, initialSensor, initialSample, onAbort, onComplete, onTerminal,
}: SonarConsoleProps & { mode: 'fixture' | 'live'; initialSector: 1 | 2 }) {
  const live = mode === 'live';
  const canPreview = !live || !!liveVideoRef || !!liveStream;
  const [initial] = useState<DiveSession>(() => live
    ? new LiveDive(initialSector, initialSensor, initialSample, levelId) : new FixtureDive(initialSector, levelId));
  const [view, setView] = useState(() => initial.tick(0, { x: 0, y: 0 }));
  const [paused, setPaused] = useState(false);
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState(false);
  const [previewSize, setPreviewSize] = useState<'S' | 'M'>('S');
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [biometricsOpen, setBiometricsOpen] = useState(false);
  const [muted, setMuted] = useState(true);
  const [musicMuted, setMusicMuted] = useState(false);
  const [sfxMuted, setSfxMuted] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [radioCue, setRadioCue] = useState<VoiceId | null>(null);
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
  const [scareUi, setScareUi] = useState<{ banner: string | null; redAlertAlpha: number }>({ banner: null, redAlertAlpha: 0 });
  const [initialRecorder] = useState(() => new DiveRecorder());
  const recorder = useRef(initialRecorder);
  const simulation = useRef(initial);
  const scareDirector = useRef(new ScareDirector());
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
  const heartbeatRing = useRef<SVGCircleElement>(null);
  const heartbeatEdge = useRef<HTMLDivElement>(null);
  const telemetryTab = useRef<HTMLButtonElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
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

  const unlockAudio = useCallback(() => {
    const player = audio.current;
    if (!player) return;
    player.unlockOnGesture();
    setMuted(player.isMuted());
  }, []);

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
    audio.current?.playKeyClick('switch');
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
    audio.current?.playKeyClick('switch');
    setManual(open);
  }, [changePause, changeSettings, clearSteering]);

  const toggleCamera = useCallback(() => {
    if (!scene3d.current) return;
    unlockAudio();
    const next = cameraModeRef.current === 'chase' ? 'cockpit' : 'chase';
    cameraModeRef.current = next;
    scene3d.current.setCameraMode(next);
    audio.current?.playKeyClick('switch');
    setCameraMode(next);
  }, [unlockAudio]);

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
    if (!player.isMuted()) player.playKeyClick('switch');
  }, []);

  const toggleMusic = useCallback((enabled: boolean) => {
    const player = audio.current;
    setMusicMuted(!enabled);
    player?.setMusicMuted(!enabled);
    player?.playKeyClick('switch');
  }, []);

  function toggleSfx(enabled: boolean) {
    setSfxMuted(!enabled);
    audio.current?.setSfxMuted(!enabled);
    if (enabled) audio.current?.playKeyClick('switch');
  }

  function toggleVoice(enabled: boolean) {
    setVoiceMuted(!enabled);
    audio.current?.setVoiceMuted(!enabled);
    if (!enabled) setRadioCue(null);
  }

  const ping = useCallback(() => {
    unlockAudio();
    if (latest.current.dive.status !== 'ACTIVE_DIVE') return;
    simulation.current.ping();
  }, [unlockAudio]);

  const whisper = useCallback(() => {
    unlockAudio();
    if (latest.current.dive.status === 'ACTIVE_DIVE') simulation.current.whisper();
  }, [unlockAudio]);

  const fireTorpedo = useCallback(() => {
    unlockAudio();
    const dive = latest.current.dive;
    if (dive.status !== 'ACTIVE_DIVE' || simulation.current.paused) return;
    if (dive.torpedoAmmo <= 0 || dive.torpedoCooldownMs > 0) {
      audio.current?.playKeyClick('error');
      return;
    }
    simulation.current.fireTorpedo();
  }, [unlockAudio]);

  const deployFlare = useCallback(() => {
    unlockAudio();
    const dive = latest.current.dive;
    if (dive.status !== 'ACTIVE_DIVE' || simulation.current.paused) return;
    if (dive.flareCharges <= 0) {
      audio.current?.playKeyClick('error');
      return;
    }
    simulation.current.deployFlare();
  }, [unlockAudio]);

  const togglePreview = useCallback(() => {
    unlockAudio();
    if (canPreview) {
      audio.current?.playKeyClick('switch');
      setPreview((open) => !open);
    }
  }, [canPreview, unlockAudio]);

  const toggleTelemetry = useCallback(() => setTelemetryOpen((open) => !open), []);
  const toggleBiometrics = useCallback(() => setBiometricsOpen((open) => !open), []);

  const onChartPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input, select, .hb-guide-bar, .hb-overlay, .hb-synthetic, .hb-junction')) return;
    fireTorpedo();
  }, [fireTorpedo]);

  function restart(sector: 1 | 2) {
    const next = live ? new LiveDive(sector, undefined, null, levelId) : new FixtureDive(sector, levelId);
    simulation.current = next;
    scareDirector.current.reset();
    setScareUi({ banner: null, redAlertAlpha: 0 });
    setRadioCue(null);
    latest.current = next.tick(0, { x: 0, y: 0 });
    recorder.current = new DiveRecorder();
    recorder.current.record(latest.current);
    guideTracker.reset(latest.current.dive.player.x);
    setGuide(guideTracker.update(latest.current.dive, live));
    setGuideVisible(true);
    setView(latest.current);
    setTelemetryOpen(false);
    setBiometricsOpen(false);
    setPreview(false);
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
      scene = new AbyssalScene({ canvas, width, height, dpr: window.devicePixelRatio, levelId });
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
  }, [fallbackToSonar, levelId, use3D]);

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
      if (event.code === 'Tab' && !event.shiftKey
          && (!(target instanceof HTMLElement) || target === document.body || target === chartWrap.current)) {
        event.preventDefault();
        if (!event.repeat) {
          toggleTelemetry();
          telemetryTab.current?.focus();
        }
        return;
      }
      if (event.code === 'KeyB' && !event.repeat) {
        event.preventDefault();
        toggleBiometrics();
        return;
      }
      const wasShift = shiftHeld.current;
      shiftHeld.current = event.key === 'Shift' || event.shiftKey;
      if (shiftHeld.current && !wasShift && !simulation.current.paused) {
        unlockAudio();
        audio.current?.playKeyClick('boost');
        audio.current?.playThrusterPulse();
      }
      const direction = MOTION_KEYS[event.code];
      if (direction) {
        event.preventDefault();
        if (!event.repeat && !simulation.current.paused) {
          unlockAudio();
          audio.current?.playKeyClick('steer');
          keys.current.set(event.code, direction);
        }
        return;
      }
      if (event.code === 'Space' && target instanceof HTMLElement && target.closest('button')) return;
      if (event.code === 'Space') event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'Space') ping();
      else if (event.code === 'KeyF') whisper();
      else if (event.code === 'KeyE') fireTorpedo();
      else if (event.code === 'KeyQ') deployFlare();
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
  }, [changeManual, changePause, changeSettings, clearSteering, deployFlare, fireTorpedo, ping, toggleAudio,
    toggleBiometrics, toggleCamera, togglePreview, toggleTelemetry, unlockAudio, whisper]);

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
    let lastBanner: string | null = null;
    let lastRedAlert = 0;
    let radioSession = simulation.current;
    let radioStarted = false;
    let radioUntil = 0;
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
      for (const direction of held) {
        const axis = PILOT_AXES[direction];
        if (!axis) continue;
        x += axis.x;
        y += axis.y;
      }
      const elapsed = previousTime === null ? 0 : time - previousTime;
      previousTime = time;
      const next = simulation.current.tick(live ? elapsed : Math.min(100, elapsed),
        { x, y, ascend: held.has('R'), dive: held.has('C') }, shiftHeld.current);
      latest.current = next;
      if (next !== before || elapsed === 0) recorder.current.record(next);
      const predatorDist = Math.hypot(next.dive.player.x - next.dive.predator.x, next.dive.player.y - next.dive.predator.y);
      const active = !simulation.current.paused && next.dive.status === 'ACTIVE_DIVE' && (!live || next.dive.lastSampleMs !== null);
      const heartbeat = sound.update({
        nowMs: time,
        pulseBpm: next.frame.pulseConf > 0 ? next.frame.pulseBpm : null,
        deltaBpm: next.deltaBpm,
        sector: next.dive.sector,
        predatorState: next.dive.predator.state,
        predatorDist,
        active,
      });
      const still = motion.current.manual || motion.current.system;
      if (heartbeatRing.current) heartbeatRing.current.style.opacity = String(still ? 0 : heartbeat);
      if (heartbeatEdge.current) {
        const highPulse = active && (next.deltaBpm ?? 0) >= PULSE_AGGRO_THRESHOLD;
        heartbeatEdge.current.dataset.active = String(highPulse);
        heartbeatEdge.current.style.opacity = String(highPulse ? 0.27 + (still ? 0 : heartbeat * 0.36) : 0);
      }
      const deepPing = next.dive.deepEchoPings > before.dive.deepEchoPings;
      if (deepPing || next.dive.pingUntilMs > before.dive.pingUntilMs) sound.triggerPing(deepPing);
      if (next.dive.echo && next.dive.echo !== before.dive.echo) sound.triggerCabinNoise();
      if (next.dive.hull < before.dive.hull) sound.triggerHullImpact();
      if (next.dive.lastSupplyMs > before.dive.lastSupplyMs) sound.playSalvagePickup();
      if (next.dive.lastTorpedoMs > before.dive.lastTorpedoMs) sound.playTorpedoLaunch();
      if (next.dive.lastFlareMs > before.dive.lastFlareMs) sound.playFlareDeploy();
      if (next.dive.lastExplosionMs > before.dive.lastExplosionMs) {
        sound.playExplosion(next.dive.leviathanHits > before.dive.leviathanHits ? 1.35 : 1);
      }
      if (next.dive.lastCacheUnlockMs > before.dive.lastCacheUnlockMs) sound.playCacheUnlock();
      const terminal = before.dive.outcome === null && next.dive.outcome !== null;
      if (radioSession !== simulation.current) {
        radioSession = simulation.current;
        radioStarted = false;
        radioUntil = 0;
        sound.resetRadio();
      }
      const radioActive = active && !sound.isMuted() && next.dive.elapsedMs > 0;
      if (radioActive || terminal) {
        const cue = sound.announceRadio(diveCallouts(before.dive, next.dive, radioActive, radioStarted), time, terminal);
        if (radioActive) radioStarted = true;
        if (cue) {
          setRadioCue(cue.id);
          radioUntil = time + Math.max(2800, cue.durationMs + 250);
        }
      }
      if (radioUntil && (time >= radioUntil || sound.isMuted() || (!active && !next.dive.outcome))) {
        setRadioCue(null);
        radioUntil = 0;
      }
      if (terminal && next.dive.outcome !== null) {
        sound.triggerOutcome(next.dive.outcome);
        onTerminal?.();
      }
      const scare: ScareSnapshot = scareDirector.current.update({
        nowMs: next.dive.elapsedMs,
        sector: next.dive.sector,
        predatorState: next.dive.predator.state,
        predatorDist,
        hull: next.dive.hull,
        oxygen: next.dive.oxygen,
        deltaBpm: next.deltaBpm,
        breathStd: next.dive.breathStd,
        reducedMotion: still,
        active,
      });
      if (scare.triggered) sound.playScareStinger(scare.triggered.stinger);
      let drewFrame = false;
      if (scene3d.current) {
        try {
          scene3d.current.render(next, still, {
            shakeIntensity: scare.shakeIntensity,
            brownoutFactor: scare.brownoutFactor,
            silhouetteProgress: scare.silhouetteProgress,
          });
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
      if (time - reactTime >= 100 || next.dive.status !== before.dive.status || scare.bannerText !== lastBanner) {
        reactTime = time;
        const mission = guideTracker.update(next.dive, live);
        setGuide((previous) => previous.completed.every((done, index) => done === mission.completed[index]) ? previous : mission);
        if (scare.bannerText !== lastBanner || Math.abs(scare.redAlertAlpha - lastRedAlert) > 0.04) {
          lastBanner = scare.bannerText;
          lastRedAlert = scare.redAlertAlpha;
          setScareUi({ banner: scare.bannerText, redAlertAlpha: scare.redAlertAlpha });
        }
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
  const isReduced = reduced || systemReduced;
  const stress = Math.max(dive.predator.state === 'HUNT' ? 0.62 : 0, Math.min(0.85, ((view.deltaBpm ?? 0) - 10) / 25));
  const mineFlash = Math.min(1, Math.max(0, (dive.hullFlashUntilMs - dive.elapsedMs) / 1200));
  const supplyAge = dive.elapsedMs - dive.lastSupplyMs;
  const supply = dive.lastSupplyMs > 0 && supplyAge < 2300;
  const checkpointSaved = dive.lastCheckpointMs > 0 && dive.elapsedMs - dive.lastCheckpointMs < 2600;
  const checkpointRespawn = dive.lastRespawnMs > 0 && dive.elapsedMs - dive.lastRespawnMs < 2800;
  const cacheAge = dive.elapsedMs - dive.lastCacheUnlockMs;
  const cacheUnlocked = dive.lastCacheUnlockMs > 0 && cacheAge < 2200;
  const deepEchoActive = dive.deepEchoUntilMs > dive.elapsedMs;
  const approachingGate = dive.listeningGates.find((g) => g.x - dive.player.x > -24 && g.x - dive.player.x <= 240);
  const gateProgress = approachingGate ? Math.max(approachingGate.syncProgress, approachingGate.bypassProgress) : 0;
  const gateStage = approachingGate?.unlocked ? 'open' : gateProgress > 0 ? 'sync' : 'lock';
  const altitude = Math.round(dive.player.z);
  const altitudeLabel = `${altitude > 0 ? '+' : ''}${altitude} m`;
  const junction = junctionReadout(dive);
  const calmPct = Math.round(dive.calmSync * 100);
  const breathArrow = dive.breathPhase === 'INHALE' ? '▲ INHALE' : dive.breathPhase === 'EXHALE' ? '▼ EXHALE' : '• STEADY';
  const fatalError = sensorError && !sensorError.recoverable ? describeSensorError(sensorError.code) : null;
  const outcome = dive.outcome ? OUTCOMES[dive.outcome] : null;
  const status = fatalError ? [fatalError.title, fatalError.action] : outcome ?? (lost ? ['SIGNAL LOST', live ? 'Dive held while awaiting fresh telemetry.'
    : 'Dive held. Restore a signal profile in Settings.']
    : paused ? ['DIVE PAUSED', 'Navigation and sensors are on hold.'] : null);

  return (
    <main className="console-shell">
      <span className="hb-bezel-mark" aria-hidden="true">HB–02 &nbsp;/&nbsp; DEEP FIELD INSTRUMENTS</span>
      <span className="hb-bezel-slits" aria-hidden="true" />
      <i className="hb-screw hb-screw-nw" aria-hidden="true" /><i className="hb-screw hb-screw-ne" aria-hidden="true" />
      <i className="hb-screw hb-screw-sw" aria-hidden="true" /><i className="hb-screw hb-screw-se" aria-hidden="true" />
      <div className="console-screen console-cinema" data-telemetry-open={telemetryOpen} data-biometrics-open={biometricsOpen}
        data-reduced={isReduced}>
        <header className="hb-header">
          <div className="hb-brand">
            <svg className="hb-emblem" viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="20" cy="20" r="17.5" />
              <circle className="hb-emblem-ring" cx="20" cy="20" r="11" />
              <circle ref={heartbeatRing} className="hb-heartbeat-ring" cx="20" cy="20" r="15" />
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
            {canPreview && <button type="button" className="hb-icon" ref={previewButton} aria-label="Camera PIP"
              aria-pressed={preview} title="Camera PIP [P]" onClick={togglePreview}><Video size={17} /></button>}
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
                {live && onCameraPresetChange && <>
                  <label htmlFor="hb-cam-preset">Camera enhance {lightStats ? `(Light ${lightStats.luma}/255)` : ''}</label>
                  <select id="hb-cam-preset" value={cameraPreset} onChange={(event) => {
                    onCameraPresetChange(event.currentTarget.value as CameraPreset);
                  }}>
                    <option value="auto">Auto (rPPG-safe)</option>
                    <option value="lowlight">Low-Light Boost</option>
                    <option value="contrast">High Contrast Preview</option>
                    <option value="raw">Raw Sensor</option>
                  </select>
                </>}
                <label className="hb-motion"><input type="checkbox" checked={!musicMuted}
                  onChange={(event) => toggleMusic(event.currentTarget.checked)} /> Adaptive abyssal music</label>
                <label className="hb-motion"><input type="checkbox" checked={!sfxMuted}
                  onChange={(event) => toggleSfx(event.currentTarget.checked)} /> Sound effects</label>
                <label className="hb-motion"><input type="checkbox" checked={!voiceMuted}
                  onChange={(event) => toggleVoice(event.currentTarget.checked)} /> Dive computer voice</label>
                <label className="hb-motion"><input type="checkbox" checked={isReduced} disabled={systemReduced}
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
                    <button type="button" onClick={() => restart(1)}><Play size={15} /> {levelId ? 'Restart mission' : 'Start full dive'}</button>
                    {!levelId && <button type="button" onClick={() => restart(2)}><RotateCcw size={15} /> Reset preview</button>}
                  </>}
                  {onComplete && <button type="button" onClick={finishDive}>
                    <FileChartColumn size={15} /> {outcome ? 'View Strip Chart Debrief' : 'Finish & Debrief'}
                  </button>}
                  {onAbort && (!live || !onComplete) && <button type="button" onClick={onAbort}>
                    <X size={15} /> {live ? 'End live dive' : levelId ? 'Mission Select' : 'Return to consent'}
                  </button>}
                </div>
                <p>Render: {fps} FPS · {live ? 'Live IPC' : 'Fixture (camera off)'}</p>
              </section>}
            </div>
          </div>
        </header>

        <section className={`hb-chart${use3D ? ' hb-chart-3d' : ''}`} ref={chartWrap}
          onPointerDown={onChartPointerDown}
          aria-label={use3D ? 'Abyssal viewport and sonar radar' : 'Tactical sonar chart'}>
          {use3D && <canvas ref={webglCanvas} className="hb-webgl-canvas" aria-hidden="true" />}
          {use3D && cameraMode === 'cockpit' && <CockpitDomeOverlay />}
          {use3D && <GlassCracksOverlay hull={dive.hull} reduced={isReduced} />}
          <div className={`hb-map-layer${use3D ? ' hb-minimap' : ''}`}>
            {use3D && <span className="hb-minimap-label">SONAR RADAR</span>}
            <canvas ref={mapCanvas} aria-hidden="true" />
          </div>
          <div className="hb-vignette-stress" style={{ opacity: stress }} aria-hidden="true" />
          <div ref={heartbeatEdge} className="hb-vignette-heartbeat" aria-hidden="true" />
          <div className="hb-vignette-hit" style={{ opacity: mineFlash }} aria-hidden="true" />
          <div className="hb-vignette-alert" style={{ opacity: isReduced ? 0 : scareUi.redAlertAlpha }} aria-hidden="true" />
          <div className="hb-vignette-pickup" style={{ opacity: supply ? Math.max(0, 1 - supplyAge / 1400) : 0 }} aria-hidden="true" />
          <div className="hb-chart-heading" title={levelId ? CAMPAIGN_LEVELS[levelId].name : undefined}>
            <span>SECTOR 0{dive.sector} / 03</span>
            <h2>{title}</h2>
            <div className="hb-progress" aria-hidden="true">{SECTORS.map((sector, i) => <i key={sector} data-filled={i < dive.sector} />)}</div>
          </div>
          <div className="hb-clock" title="Elapsed dive time"><Clock3 size={15} aria-hidden="true" />{timer(dive.elapsedMs)}</div>
          {use3D && <button type="button" className="hb-camera-pill" aria-label={`Switch to ${cameraMode === 'chase' ? 'cockpit' : 'third-person'} camera`}
            onClick={toggleCamera}><Video size={13} aria-hidden="true" />{cameraMode === 'chase' ? '3RD PERSON [V]' : 'COCKPIT [V]'}</button>}
          <div className="hb-altimeter" role="meter" aria-label="Vertical Depth Altimeter"
            aria-valuemin={MIN_ALTITUDE} aria-valuemax={MAX_ALTITUDE} aria-valuenow={altitude}
            aria-valuetext={`${altitudeLabel} relative to trim`} title="Ascend ↑ / R · Dive ↓ / C">
            <span>ALT</span>
            <div className="hb-altimeter-scale" aria-hidden="true">
              <i style={{ bottom: `${100 * (dive.player.z - MIN_ALTITUDE) / (MAX_ALTITUDE - MIN_ALTITUDE)}%` }} />
            </div>
            <strong>{altitudeLabel}</strong>
          </div>
          <div className="hb-junction" aria-label="Junction compass">
            <div className="hb-junction-meta">
              <strong>{junction.fork ? (junction.fork.distance ? `JUNCTION · ${junction.fork.distance}m` : 'JUNCTION · IN FORK') : 'NAVIGATION'}</strong>
              <span>{junction.gateDistance !== null ? `GATE ${junction.gateDistance}m` : 'GATE —'}</span>
              <span>{junction.cacheDistance !== null ? `VOICE CACHE ${junction.cacheDistance}m` : 'CACHE —'}</span>
            </div>
            {junction.fork && <div className="hb-junction-roads">
              <span data-road="NORTH" data-active={junction.fork.activeSide === 'NORTH'}>
                ▲ NORTH · {junction.fork.north}{junction.fork.activeSide === 'NORTH' && <b> ACTIVE</b>}
              </span>
              <span data-road="SOUTH" data-active={junction.fork.activeSide === 'SOUTH'}>
                ▼ SOUTH · {junction.fork.south}{junction.fork.activeSide === 'SOUTH' && <b> ACTIVE</b>}
              </span>
            </div>}
          </div>
          <div className="hb-guide-dock">
            {!outcome && <CameraSignalReadout pushFps={lightStats?.pushFps} pulseConf={lost ? null : view.frame.pulseConf} />}
            {!status && <SignalImpactRibbon impacts={dive.signalImpacts} elapsedMs={dive.elapsedMs} />}
            {guideVisible && !status && <div className="hb-guide-bar">
              <div className="hb-guide-copy" aria-live="polite">
                <strong>{guide.allComplete ? 'MISSION COMPLETE' : `[${guide.badge}] ${guide.title}`}</strong>
                {!guide.allComplete && <p>{guide.instruction}</p>}
              </div>
              <div className="hb-guide-steps" aria-label={`${guide.completed.filter(Boolean).length} of 4 steps complete`}>
                {PROGRESS_STEPS.map((step, i) => <i key={step} data-done={guide.completed[i]} aria-hidden="true" />)}
              </div>
              <button type="button" className="hb-guide-close" aria-label="Dismiss mission guide"
                onClick={() => { audio.current?.playKeyClick('switch'); setGuideVisible(false); manualButton.current?.focus(); }}>
                <X size={14} aria-hidden="true" />
              </button>
            </div>}
            <div className="hb-viewport-status" aria-live="polite">
              {scareUi.banner && !status && <span className="hb-scare-pill">{scareUi.banner}</span>}
              {dive.boosting && !status && <span>FLANK BOOST</span>}
              {dive.leviathanStunMs > 0 && !status && <span className="hb-salvage-pill">LEVIATHAN STUNNED</span>}
              {supply && <span className="hb-pickup-pill">SUPPLY &amp; O₂ · +30% O₂ · +1 HULL · +1 TORP</span>}
              {checkpointRespawn ? <span className="hb-checkpoint-pill">CHECKPOINT RESTORED · NO RETRIES LEFT</span>
                : checkpointSaved && <span className="hb-checkpoint-pill">CHECKPOINT SAVED · {dive.checkpointRetries} RETRY</span>}
              {cacheUnlocked && <span className="hb-cache-pill">VOICE CACHE UNLOCKED · +1 TORP · +1 FLARE</span>}
              {dive.gateAlarmUntilMs > dive.elapsedMs && !status && <span className="hb-scare-pill">GATE ALARM BREACH · +180m NOISE</span>}
              {!status && dive.predator.searchlight?.contact === 'DETECTED' && <span className="hb-scare-pill">SEARCHLIGHT CONTACT · HOLD BREATH TO EVADE</span>}
              {!status && dive.predator.searchlight?.contact === 'EVADED' && <span className="hb-checkpoint-pill">SWEEP EVADED · FLOODLIGHTS OFF</span>}
              {!status && dive.blackout && <span className="hb-blackout-pill">
                {dive.blackout.reveal === 'DEEP_ECHO' ? 'BLACKOUT · DEEP ECHO WIREFRAME'
                  : dive.blackout.reveal === 'SONAR' ? 'BLACKOUT · SHORT-RANGE SONAR'
                    : 'BLACKOUT · CLOSE EYES 0.5s OR PRESS SPACE'}
              </span>}
            </div>
            {radioCue && !outcome && !status && <div className="hb-radio-caption" role="status">
              <strong>HB–02 RADIO</strong><span>{VOICE_LINES[radioCue]}</span>
            </div>}
          </div>
          {approachingGate && !status && (
            <aside className="hb-gate-hud" data-stage={gateStage} aria-label="Bio-Lock Iris">
              <div className="hb-gate-hud-head">
                <strong>BIO-LOCK IRIS · {Math.max(0, Math.round(approachingGate.x - dive.player.x))}m</strong>
                <span role="status">{gateStage === 'open' ? 'OPEN' : gateStage === 'sync' ? 'SYNCING' : 'LOCKED'}</span>
              </div>
              <div className="hb-gate-bar" aria-hidden="true">
                <i style={{ width: `${gateStage === 'open' ? 100 : Math.round(gateProgress * 100)}%` }} />
              </div>
              <p>{gateStage === 'open' ? 'Align with the glowing central aperture and throttle through.'
                : 'CALM BREATH (2.5s) OR HOLD BREATH TO OPEN — OR RAM [ALARM]'}</p>
            </aside>
          )}
          {!status && (
            <div className="hb-biosync-strip" aria-label="Presage biometric gameplay status">
              <span className="hb-bio-chip" data-active={dive.deadSilentActive || dive.silentBallastActive}
                title={dive.deadSilentActive ? 'Optional tactic. Resume normal breathing whenever needed.' : undefined}>
                {dive.deadSilentActive
                  ? `DEAD SILENT · 10m · O₂ ×2.4 · ${Math.ceil((DEAD_SILENT_CHARGE_MS + DEAD_SILENT_WINDOW_MS - dive.flatBreathMs) / 1000)}s`
                  : dive.silentBallastActive ? 'SILENT BALLAST · -35% RING · +O₂' : `BIO-CALM ${calmPct}% · ${breathArrow}`}
              </span>
              {deepEchoActive && <span className="hb-bio-chip hb-bio-echo">EYE SHUTTER · DEEP ECHO 2× STUN</span>}
              {junction.cacheDistance !== null && junction.cacheDistance <= 110 && <span className="hb-bio-chip hb-bio-voice">VOICE CACHE · SPEAK ALOUD</span>}
            </div>
          )}
          {!use3D && <div className="hb-scale" aria-hidden="true"><i />100 m</div>}
          <div className="hb-extraction"><span>EXTRACTION</span><ChevronRight size={14} aria-hidden="true" />
            {Math.round(dive.lengthM - dive.player.x).toLocaleString('en-US')} m</div>
          {preview && canPreview && <section className={`hb-synthetic${live ? ' hb-live-pip' : ''}`} data-size={previewSize}
            aria-label={live ? 'Live optical preview' : 'Fixture optical preview'}>
            <div className="hb-pip-header">
              <span><i /> {live ? 'LIVE PIP' : 'SIMULATED'}</span>
              {(['S', 'M'] as const).map((size) => <button key={size} type="button" aria-pressed={previewSize === size}
                aria-label={size === 'S' ? 'Small preview' : 'Medium preview'} onClick={() => setPreviewSize(size)}>{size}</button>)}
              <button type="button" aria-label="Close preview" onClick={() => { setPreview(false); previewButton.current?.focus(); }}>
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            {live ? <>
              <video ref={pipVideoRef} className="hb-pip-video"
                style={{ filter: previewCssFilter(cameraPreset, lightStats?.luma ?? 95, lightStats?.backlit, lightStats?.gain) }}
                aria-label="Mirrored live camera preview" muted playsInline autoPlay />
              <span role="status">FACE LIGHT · {lightStats?.statusLabel ?? 'Checking'}</span>
            </> : <SyntheticPreview />}
          </section>}
          {sensorError?.recoverable && <p className="hb-sensor-banner" role="status">{sensorError.message || sensorError.code}</p>}
          {status && <div className="hb-overlay">
            <div className="hb-overlay-content" role={fatalError ? 'alert' : undefined}>
              <span>{fatalError || lost ? 'SENSOR INTERRUPT' : outcome ? 'DIVE REPORT' : 'COMMAND HOLD'}</span>
              <h3>{status[0]}</h3>
              <p>{status[1]}</p>
              {outcome && radioCue && <p className="hb-radio-caption" role="status">
                <strong>HB–02 RADIO</strong><span>{VOICE_LINES[radioCue]}</span>
              </p>}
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

        <button type="button" className="hb-telemetry-tab" ref={telemetryTab} aria-expanded={telemetryOpen} aria-controls="hb-telemetry"
          title="Telemetry [Tab]" onClick={toggleTelemetry}>{telemetryOpen ? '▶' : '◀'} TELEMETRY</button>
        <div className="hb-telemetry-drawer" id="hb-telemetry" inert={!telemetryOpen}>
          <TelemetryRail view={view} preview={preview} use3D={use3D} controlsDisabled={paused || lost || !!outcome || !!fatalError}
            onPing={ping} onWhisper={whisper} onTorpedo={fireTorpedo} onFlare={deployFlare} onPreview={togglePreview} onCamera={toggleCamera}
            onHold={(id, key) => { unlockAudio(); audio.current?.playKeyClick('steer'); touches.current.set(id, key); }}
            onRelease={(id) => touches.current.delete(id)}
            onTap={(key) => { unlockAudio(); audio.current?.playKeyClick('steer'); tap.current = { key, until: performance.now() + 130 }; }} />
        </div>
        <footer className="hb-biometric-drawer">
          <div className="hb-drawer-bar">
            <button type="button" className="hb-biometric-tab" aria-expanded={biometricsOpen} aria-controls="hb-biometrics"
              title="Biometrics [B]" onClick={toggleBiometrics}>{biometricsOpen ? '▼' : '▲'} BIOMETRICS
              <span>· {lost || view.frame.pulseBpm === null ? '—' : Math.round(view.frame.pulseBpm)} BPM
                {' · '}{lost || view.frame.breathBpm === null ? '—' : Math.round(view.frame.breathBpm)} RPM</span>
            </button>
            <div className="hb-mini-vitals" aria-label="Essential dive telemetry">
              <span>O₂ {Math.ceil(dive.oxygen)}%</span><span>HULL {dive.hull}/{dive.maxHull}</span>
              <span>TORP {dive.torpedoAmmo} / FLARE {dive.flareCharges}</span><span>SYNC {calmPct}%</span>
            </div>
          </div>
          <section className="hb-scopes" id="hb-biometrics" aria-label="Biometric oscilloscopes" inert={!biometricsOpen}>
            <Oscilloscope kind="pulse" view={view} canvasRef={pulseCanvas} />
            <Oscilloscope kind="breath" view={view} canvasRef={breathCanvas} />
          </section>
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
              <dt>W / S</dt><dd>Forward and reverse throttle with momentum and drag.</dd>
              <dt>A / D or ← / →</dt><dd>Steer left or right.</dd>
              <dt>↑ / ↓ or R / C</dt><dd>Ascend or dive between −16 m and +22 m. Check the vertical altimeter.</dd>
              <dt>SHIFT</dt><dd>Flank Boost. Faster velocity and FOV warp at higher noise &amp; O₂ cost.</dd>
              <dt>E / Left Click</dt><dd>Acoustic Torpedo (3 max). Demolishes mines or stuns the Leviathan for 7s; triggers a +160 m noise burst.</dd>
              <dt>Q</dt><dd>Countermeasure Flare (2 charges, 14s recharge). Blinds and diverts a hunting Leviathan for 6s.</dd>
              <dt>Eye shutter (0.5s) / SPACE</dt><dd>Active Sonar. Closing your eyes for 0.5s in live mode fires Deep Echolocation (620m cyan scan + 2× Leviathan torpedo stun = 14s).</dd>
              <dt>Speak aloud / F</dt><dd>Drop a Decoy Echo AND shatter sealed violet Voice Resonance Caches (+1 Torpedo &amp; +1 Flare) in live mode.</dd>
              <dt>V / P / M / Esc</dt><dd>Switch 3D chase/cockpit dome view, toggle PIP preview, mute audio, or pause.</dd>
              <dt>Tab / B</dt><dd>Open telemetry from the viewport, or toggle biometric scopes. Neither drawer pauses the dive.</dd>
            </dl>
          </section>
          <section aria-labelledby="hb-manual-world">
            <h3 id="hb-manual-world">Hazards &amp; pickups</h3>
            <dl>
              <dt>Depth-layered mines and arches</dt><dd>Ascend over seabed mines and dive below overhead arches. Mine contact costs one hull plate.</dd>
              <dt>Supply &amp; O₂ Beacons</dt><dd>Restore +30% O₂, +1 hull plate, and +1 torpedo at each beacon, up to capacity.</dd>
              <dt>Checkpoint Buoys</dt><dd>Pass close to save your supplies and position. One hull breach per dive can return you to the latest buoy.</dd>
              <dt>Bio-Lock Iris Gates</dt><dd>Open the central aperture with calm breathing for 2.5s, a calm pulse, or Dead Silent. Throttling against a locked iris can force it open at the cost of an alarm burst.</dd>
              <dt>Sonic Seal Vaults</dt><dd>Speak within 110 m of a violet vault to open it and get +1 Torpedo &amp; +1 Flare. Press F for a keyboard decoy if visual speech is unavailable.</dd>
              <dt>Anglerfish Leviathan</dt><dd>A higher pulse lets it hear farther and hunt faster. In Sectors 2–3, move outside the sweep or use Dead Silent to cut floodlights and evade detection.</dd>
              <dt>Blackout pockets</dt><dd>Close your eyes for 0.5s to reveal terrain and double torpedo stun time. SPACE gives a shorter-range sonar view without a shutter signal.</dd>
            </dl>
          </section>
          <section aria-labelledby="hb-manual-biometrics">
            <h3 id="hb-manual-biometrics">Presage SmartSpectra Biometric Verbs</h3>
            <p><strong>1. Pulse:</strong> Elevated BPM expands your acoustic ring. <strong>2. Breathing:</strong> Slow, steady breaths charge <em>Silent Ballast</em> (−35% ring, +2.2%/s O₂ regen). <strong>3. Voice:</strong> Speaking aloud drops Decoy Echoes &amp; unlocks Sonic Seal Vaults. <strong>4. Eye Shutter (0.5s):</strong> Unleashes Deep Echolocation &amp; exposes the Leviathan weak spot.</p>
          </section>
        </div>
        <footer><button type="button" onClick={() => { setGuideVisible(true); changeManual(false); }}>Show mission guide</button></footer>
      </dialog>}
    </main>
  );
}
