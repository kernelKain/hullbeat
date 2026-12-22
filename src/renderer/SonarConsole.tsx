import {
  AudioLines, ChevronRight, Clock3, HeartPulse, Pause, Play, RotateCcw, ScanEye,
  SlidersHorizontal, Sun, Volume2, VolumeX, Waves, X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Point } from '../engine/predatorAi';
import { FixtureDive, type Profile } from './fixtureDive';
import { Oscilloscope } from './Oscilloscope';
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
const AXES: Readonly<Record<SteerKey, Point>> = {
  W: { x: 0, y: -1 }, A: { x: -1, y: 0 }, S: { x: 0, y: 1 }, D: { x: 1, y: 0 },
};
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

function soundPing(audio: AudioContext | null) {
  if (!audio || audio.state !== 'running') return;
  const tone = audio.createOscillator();
  const amp = audio.createGain();
  const at = audio.currentTime;
  tone.frequency.setValueAtTime(760, at);
  tone.frequency.exponentialRampToValueAtTime(490, at + 0.17);
  amp.gain.setValueAtTime(0.001, at);
  amp.gain.exponentialRampToValueAtTime(0.055, at + 0.018);
  amp.gain.exponentialRampToValueAtTime(0.001, at + 0.27);
  tone.connect(amp).connect(audio.destination);
  tone.onended = () => { tone.disconnect(); amp.disconnect(); };
  tone.start(at);
  tone.stop(at + 0.28);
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

export function SonarConsole() {
  const [initial] = useState(() => new FixtureDive());
  const [view, setView] = useState(() => initial.tick(0, { x: 0, y: 0 }));
  const [paused, setPaused] = useState(false);
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState(false);
  const [muted, setMuted] = useState(true);
  const [bright, setBright] = useState(false);
  const [profile, setProfile] = useState<Profile>('steady');
  const [reduced, setReduced] = useState(false);
  const [systemReduced, setSystemReduced] = useState(false);
  const simulation = useRef(initial);
  const latest = useRef(view);
  const settingsOpen = useRef(false);
  const soundEnabled = useRef(false);
  const motion = useRef({ system: false, manual: false });
  const keys = useRef(new Map<string, SteerKey>());
  const touches = useRef(new Map<number, SteerKey>());
  const tap = useRef<{ key: SteerKey; until: number } | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const pulseCanvas = useRef<HTMLCanvasElement>(null);
  const breathCanvas = useRef<HTMLCanvasElement>(null);
  const settingsWrap = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const profileSelect = useRef<HTMLSelectElement>(null);

  const clearSteering = useCallback(() => {
    keys.current.clear();
    touches.current.clear();
    tap.current = null;
  }, []);

  const changeSettings = useCallback((next: boolean, restoreFocus = false) => {
    settingsOpen.current = next;
    setSettings(next);
    clearSteering();
    if (restoreFocus) settingsButton.current?.focus();
  }, [clearSteering]);

  const changePause = useCallback((next: boolean) => {
    if (latest.current.dive.outcome) return;
    simulation.current.paused = next;
    clearSteering();
    setPaused(next);
  }, [clearSteering]);

  const toggleAudio = useCallback(() => {
    const next = !soundEnabled.current;
    soundEnabled.current = next;
    setMuted(!next);
    if (next && typeof AudioContext !== 'undefined') {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    }
  }, []);

  const ping = useCallback(() => {
    if (latest.current.dive.status !== 'ACTIVE_DIVE') return;
    if (soundEnabled.current && audio.current?.state === 'suspended') {
      void audio.current.resume().catch(() => {});
    }
    simulation.current.ping();
  }, []);

  const whisper = useCallback(() => {
    if (latest.current.dive.status === 'ACTIVE_DIVE') simulation.current.whisper();
  }, []);

  const togglePreview = useCallback(() => { setPreview((open) => !open); }, []);

  function restart(sector: 1 | 2) {
    const next = new FixtureDive(sector);
    simulation.current = next;
    latest.current = next.tick(0, { x: 0, y: 0 });
    setView(latest.current);
    setProfile('steady');
    changePause(false);
    changeSettings(false, settingsOpen.current);
  }

  useEffect(() => {
    if (settings) profileSelect.current?.focus();
  }, [settings]);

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
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.code === 'Escape') {
        event.preventDefault();
        if (event.repeat) return;
        if (settingsOpen.current) changeSettings(false, true);
        else changePause(!simulation.current.paused);
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])')) return;
      if (settingsOpen.current) return;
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
    }
    function keyup(event: KeyboardEvent) { keys.current.delete(event.code); }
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
  }, [changePause, changeSettings, clearSteering, ping, toggleAudio, togglePreview, whisper]);

  useEffect(() => {
    const chart = surface(mapCanvas.current);
    const pulse = surface(pulseCanvas.current);
    const breath = surface(breathCanvas.current);
    const surfaces = [chart, pulse, breath];
    let dirty = true;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const layer = surfaces.find((item) => item?.canvas === entry.target);
        if (!layer) continue;
        const { width: w, height: h } = entry.contentRect;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        layer.w = w;
        layer.h = h;
        layer.canvas.width = Math.max(1, Math.round(w * dpr));
        layer.canvas.height = Math.max(1, Math.round(h * dpr));
        layer.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (layer === chart) {
          layer.canvas.parentElement?.style.setProperty('--scale-line', `${100 * sonarScale(w, h)}px`);
        }
        dirty = true;
      }
    });
    for (const layer of surfaces) if (layer) observer.observe(layer.canvas);
    let animation = 0;
    let previousTime: number | null = null;
    let reactTime = -Infinity;
    let painted: typeof latest.current | null = null;
    let lastMotion = false;
    function paint(time: number) {
      const before = latest.current;
      let x = 0;
      let y = 0;
      const held = new Set([...keys.current.values(), ...touches.current.values()]);
      if (tap.current && time < tap.current.until) held.add(tap.current.key);
      for (const direction of held) {
        x += AXES[direction].x;
        y += AXES[direction].y;
      }
      const delta = previousTime === null ? 0 : Math.min(100, time - previousTime);
      previousTime = time;
      const next = simulation.current.tick(delta, { x, y });
      latest.current = next;
      if (soundEnabled.current && next.dive.pingUntilMs > before.dive.pingUntilMs) soundPing(audio.current);
      const still = motion.current.manual || motion.current.system;
      if (dirty || painted !== next || still !== lastMotion) {
        const stale = next.dive.status === 'SENSOR_STALE';
        if (chart) drawSonar(chart.ctx, chart.w, chart.h, next, still);
        if (pulse) drawScope(pulse.ctx, pulse.w, pulse.h, next.frame.ppgTrace, 'pulse', stale);
        if (breath) drawScope(breath.ctx, breath.w, breath.h, next.frame.breathTrace, 'breath',
          stale || next.frame.breathConf < 45 || next.dive.respiratoryLockPaused);
        dirty = false;
        painted = next;
        lastMotion = still;
      }
      if (time - reactTime >= 100 || next.dive.status !== before.dive.status) {
        reactTime = time;
        setView(next);
      }
      animation = requestAnimationFrame(paint);
    }
    animation = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(animation);
      observer.disconnect();
      const sound = audio.current;
      audio.current = null;
      if (sound && sound.state !== 'closed') void sound.close().catch(() => {});
    };
  }, []);

  const { dive } = view;
  const title = SECTORS[dive.sector - 1];
  const lost = dive.status === 'SENSOR_STALE';
  const outcome = dive.outcome ? OUTCOMES[dive.outcome] : null;
  const status = outcome ?? (lost ? ['SIGNAL LOST', 'Dive held. Restore a signal profile in Settings.']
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
            <span className="hb-fixture" title="Synthetic signals · camera off"><i />FIXTURE</span>
          </div>
          <div className="hb-attribution" aria-label="Synthetic signal sources">
            {ATTESTATIONS.map(({ Icon, label, detail }) => (
              <div key={label}><Icon size={16} aria-hidden="true" /><span><b>{label}</b><small>{detail}</small></span></div>
            ))}
          </div>
          <div className="hb-toolbar">
            <button type="button" className="hb-icon" aria-label={paused ? 'Resume dive' : 'Pause dive'}
              title={paused ? 'Resume dive [Esc]' : 'Pause dive [Esc]'} disabled={!!outcome}
              onClick={() => changePause(!simulation.current.paused)}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>
            <button type="button" className="hb-icon" aria-label={muted ? 'Unmute' : 'Mute'}
              title={muted ? 'Unmute [M]' : 'Mute [M]'} onClick={toggleAudio}>{muted ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
            <button type="button" className="hb-icon" aria-label="Bright bezel" aria-pressed={bright} title="Bright bezel"
              onClick={() => setBright((on) => !on)}><Sun size={17} /></button>
            <div className="hb-settings-wrap" ref={settingsWrap}>
              <button type="button" className="hb-icon" ref={settingsButton} aria-label="Settings" aria-expanded={settings}
                aria-controls="hb-settings" title="Settings" onClick={() => changeSettings(!settings)}><SlidersHorizontal size={17} /></button>
              {settings && <section className="hb-settings" id="hb-settings" aria-label="Console settings">
                <div className="hb-settings-title"><h2>Console settings</h2>
                  <button type="button" className="hb-icon" aria-label="Close settings" onClick={() => changeSettings(false, true)}><X size={16} /></button>
                </div>
                <label htmlFor="hb-profile">Signal profile</label>
                <select id="hb-profile" ref={profileSelect} value={profile} onChange={(event) => {
                  const next = event.currentTarget.value as Profile;
                  simulation.current.profile = next;
                  setProfile(next);
                }}>
                  {PROFILES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <label className="hb-motion"><input type="checkbox" checked={reduced || systemReduced} disabled={systemReduced}
                  onChange={(event) => { motion.current.manual = event.currentTarget.checked; setReduced(event.currentTarget.checked); }} />
                  {systemReduced ? 'Reduced motion (system)' : 'Reduced motion'}</label>
                <div className="hb-settings-actions">
                  <button type="button" onClick={() => restart(1)}><Play size={15} /> Start full dive</button>
                  <button type="button" onClick={() => restart(2)}><RotateCcw size={15} /> Reset preview</button>
                </div>
                <p>Synthetic signals · camera off</p>
              </section>}
            </div>
          </div>
        </header>

        <section className="hb-chart" aria-label="Tactical sonar chart">
          <canvas ref={mapCanvas} aria-hidden="true" />
          <div className="hb-chart-heading">
            <span>SECTOR 0{dive.sector} / 03</span>
            <h2>{title}</h2>
            <div className="hb-progress" aria-hidden="true">{SECTORS.map((sector, i) => <i key={sector} data-filled={i < dive.sector} />)}</div>
          </div>
          <div className="hb-clock" title="Elapsed dive time"><Clock3 size={15} aria-hidden="true" />{timer(dive.elapsedMs)}</div>
          <div className="hb-scale" aria-hidden="true"><i />100 m</div>
          <div className="hb-extraction"><span>EXTRACTION</span><ChevronRight size={14} aria-hidden="true" />
            {Math.round(3000 - dive.player.x).toLocaleString('en-US')} m</div>
          {preview && <SyntheticPreview />}
          {status && <div className="hb-overlay">
            <div className="hb-overlay-content">
              <span>{outcome ? 'DIVE REPORT' : lost ? 'SENSOR INTERRUPT' : 'COMMAND HOLD'}</span>
              <h3>{status[0]}</h3>
              <p>{status[1]}</p>
              {outcome ? <button type="button" onClick={() => restart(1)}><RotateCcw size={16} /> Dive again</button>
                : lost ? <button type="button" onClick={() => changeSettings(true)}><SlidersHorizontal size={16} /> Settings</button>
                  : <button type="button" onClick={() => changePause(false)}><Play size={16} /> Resume dive</button>}
            </div>
          </div>}
        </section>

        <TelemetryRail view={view} preview={preview} controlsDisabled={paused || lost || !!outcome}
          onPing={ping} onWhisper={whisper} onPreview={togglePreview}
          onHold={(id, key) => touches.current.set(id, key)} onRelease={(id) => touches.current.delete(id)}
          onTap={(key) => { tap.current = { key, until: performance.now() + 130 }; }} />
        <footer className="hb-scopes" aria-label="Biometric oscilloscopes">
          <Oscilloscope kind="pulse" view={view} canvasRef={pulseCanvas} />
          <Oscilloscope kind="breath" view={view} canvasRef={breathCanvas} />
        </footer>
      </div>
    </main>
  );
}
