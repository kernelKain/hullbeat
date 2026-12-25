import type { LevelId } from '../engine/campaign';
import type { DiveOutcome, PredatorState } from '../shared/contracts';
import { createMasterMix, loadAudioSettings, saveAudioSettings, SILENCE_SCARE_MS, type MasterMixChain } from './audioMix';
import { AbyssalMusic } from './abyssalMusic';
import { AudioAssetBank, type RadioCue, type VoiceId } from './audioAssets';
import type { AudioContextLike } from './starterAudio';

export interface HydrophoneUpdate {
  nowMs: number;
  pulseBpm: number | null;
  deltaBpm: number | null;
  sector: 1 | 2 | 3;
  predatorState: PredatorState;
  predatorDist: number;
  levelId?: LevelId;
  playerPos?: { x: number; y: number; z?: number };
  predatorPos?: { x: number; y: number; z?: number };
  active: boolean;
}

export type KeyClickKind = 'switch' | 'steer' | 'boost' | 'error';
export type ScareStingerType = 'ambush' | 'silhouette' | 'brownout';
const HEART_DUB_DELAY_MS = 155;

type GainNodeLike = ReturnType<AudioContextLike['createGain']>;
type FilterNodeLike = ReturnType<AudioContextLike['createBiquadFilter']>;
type OscillatorLike = ReturnType<AudioContextLike['createOscillator']>;
type AudioParamLike = GainNodeLike['gain'] & { cancelAndHoldAtTime?(at: number): unknown };
type FilterSpec = { type: BiquadFilterType; hz: number; q?: number };

interface Tone {
  from: number;
  to: number;
  seconds: number;
  peak: number;
  delay?: number;
  attack?: number;
  wave?: OscillatorType;
  filter?: FilterSpec;
}

interface Voice {
  oscillator: OscillatorLike;
  gain: GainNodeLike;
  filter: FilterNodeLike | null;
  start: number;
  end: number;
  channel: 'sfx' | 'radio';
}

interface AudioGraph {
  context: AudioContextLike;
  master: GainNodeLike;
  bed: GainNodeLike;
  filter: FilterNodeLike;
  oscillator: OscillatorLike;
  music: AbyssalMusic | null;
  radio: GainNodeLike | null;
  assets: AudioAssetBank;
  mix: MasterMixChain | null;
}

const RAMP = 0.018;
const FLOOR = 0.0001;
const BED_GAIN = 0.024;
const GROAN_MS = { 1: 10_500, 2: 8500, 3: 6800 };
const CLICK_MODES = {
  HUNT: { minMs: 240, maxMs: 480, range: Infinity, scale: 450, peak: 0.045 },
  INVESTIGATE_ECHO: { minMs: 480, maxMs: 850, range: 420, scale: 420, peak: 0.028 },
  PATROL: { minMs: 1100, maxMs: 1800, range: 340, scale: 340, peak: 0.012 },
  RETREAT: { minMs: 950, maxMs: 950, range: 300, scale: 300, peak: 0.009 },
} satisfies Record<PredatorState, { minMs: number; maxMs: number; range: number; scale: number; peak: number }>;

const SCARE_DUCK_MS: Record<ScareStingerType, number> = {
  ambush: 1100,
  silhouette: 850,
  brownout: 700,
};

function hold(parameter: AudioParamLike, at: number) {
  if (parameter.cancelAndHoldAtTime) parameter.cancelAndHoldAtTime(at);
  else parameter.cancelScheduledValues(at);
}

function stop(oscillator: OscillatorLike, at?: number) {
  try { oscillator.stop(at); } catch { /* The source can already have ended. */ }
}

function makeFilter(context: AudioContextLike, { type, hz, q }: FilterSpec, at: number) {
  const filter: FilterNodeLike & { Q?: AudioParamLike } = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(hz, at);
  if (q !== undefined) filter.Q?.setValueAtTime(q, at);
  return filter;
}

function createGraph(context: AudioContextLike, active: boolean, withMusic: boolean, withSfx: boolean, withVoice: boolean): AudioGraph {
  const at = context.currentTime;
  const master = context.createGain();
  const bed = context.createGain();
  const filter = makeFilter(context, { type: 'lowpass', hz: 140 }, at);
  const oscillator = context.createOscillator();
  master.gain.setValueAtTime(0, at);
  bed.gain.setValueAtTime(active && withSfx ? BED_GAIN : 0, at);
  master.connect(context.destination);
  bed.connect(master);
  filter.connect(bed);
  oscillator.type = 'triangle';
  oscillator.frequency.setValueAtTime(54, at);
  oscillator.connect(filter);
  oscillator.start(at);
  const native = 'decodeAudioData' in context && 'createBufferSource' in context
    && 'createDynamicsCompressor' in context && 'createPanner' in context && 'createConvolver' in context
    ? context as AudioContext : undefined;
  const mix = native ? createMasterMix(native, loadAudioSettings()) : null;
  if (mix) {
    master.disconnect();
    master.connect(mix.sfxBus);
  }
  const radio = native ? context.createGain() : null;
  radio?.connect(mix ? mix.voiceBus : context.destination);
  const assets = new AudioAssetBank({
    context: native, sfxDestination: mix ? mix.sfxBus : master, voiceDestination: radio ?? undefined,
  });
  assets.setSfxEnabled(withSfx);
  assets.setVoiceEnabled(withVoice);
  void assets.preload();
  const music = withMusic ? new AbyssalMusic(context, mix ? mix.musicBus : master, native ? assets : undefined) : null;
  return { context, master, bed, filter, oscillator, music, radio, assets, mix };
}

export class HydrophoneAudio {
  private muted = true;
  private userExplicitMute = false;
  private musicMuted = false;
  private voiceMuted = false;
  private sfxMuted = false;
  private active = false;
  private audible = false;
  private disposed = false;
  private graph: AudioGraph | null = null;
  private readonly voices = new Set<Voice>();
  private lastBeat = -Infinity;
  private lastClick = -Infinity;
  private lastGroan = -Infinity;
  private lastBubble = -Infinity;
  private lastSilenceScare = -Infinity;
  private silenceScareUntil = -Infinity;
  private lastPredatorDist = Infinity;

  constructor(private readonly factory: () => AudioContextLike = () => new AudioContext()) {}

  isMuted(): boolean { return this.muted; }

  isMusicMuted(): boolean { return this.musicMuted; }

  setMusicMuted(muted: boolean): void {
    if (this.disposed) return;
    this.musicMuted = muted;
    const s = loadAudioSettings(); saveAudioSettings({ ...s, musicVolume: muted ? 0 : Math.max(0.5, s.musicVolume) });
    if (!this.graph) return;
    if (!muted && !this.graph.music) {
      this.graph.music = new AbyssalMusic(this.graph.context, this.graph.master, this.graph.radio ? this.graph.assets : undefined);
    }
    this.graph.music?.setMusicEnabled(!muted);
  }

  setVoiceMuted(muted: boolean): void {
    if (this.disposed) return;
    this.voiceMuted = muted;
    this.graph?.assets.setVoiceEnabled(!muted);
  }

  setSfxMuted(muted: boolean): void {
    if (this.disposed || this.sfxMuted === muted) return;
    this.sfxMuted = muted;
    const graph = this.graph;
    if (!graph) return;
    graph.assets.setSfxEnabled(!muted);
    const at = graph.context.currentTime;
    hold(graph.bed.gain, at);
    graph.bed.gain.setTargetAtTime(this.audible && !muted ? BED_GAIN : 0, at, RAMP);
    if (muted) this.fadeVoices(at, 'sfx');
  }

  resetRadio(): void { this.graph?.assets.cancelRadio(true); }

  announceRadio(ids: readonly VoiceId[], nowMs: number, terminal = false): RadioCue | null {
    const graph = this.runningGraph();
    if (!graph || this.voiceMuted || (!this.active && !terminal)) return null;
    if (terminal) graph.assets.cancelRadio();
    for (const id of ids) graph.assets.playVoice(id, nowMs);
    return graph.assets.tickVoice(nowMs, (id) => {
      const at = graph.context.currentTime;
      const radio = graph.radio ?? graph.master;
      const urgent = ['gate_alarm', 'predator_hunt', 'hull_hit', 'oxygen_low', 'hull_breach'].includes(id);
      const highpass: FilterSpec = { type: 'highpass', hz: 340 };
      const notes = urgent ? [980, 740, 740] : id === 'extracted' ? [640, 850, 1120] : [730, 925];
      const voices = [
        this.play(graph, at, { from: 1150, to: 820, seconds: 0.035, peak: 0.025, attack: 0.004, wave: 'square', filter: highpass }, 'radio', radio),
        ...notes.map((hz, i) => this.play(graph, at, {
          from: hz, to: hz * 0.94, seconds: 0.09, peak: 0.033, attack: 0.008, delay: 0.05 + i * 0.12,
          filter: { type: 'bandpass', hz: 1350, q: 1.5 },
        }, 'radio', radio)),
      ];
      return { durationMs: 140 + (notes.length - 1) * 120, stop: () => {
        for (const voice of voices) if (voice && this.voices.has(voice)) {
          stop(voice.oscillator);
          this.release(voice);
        }
      } };
    });
  }

  unlockOnGesture(): void {
    if (this.disposed || this.userExplicitMute || !this.muted) return;
    this.setMuted(false);
  }

  setMuted(muted: boolean): void {
    if (this.disposed) return;
    this.userExplicitMute = muted;
    if (!muted && this.graph === null) {
      let context: AudioContextLike | undefined;
      try {
        context = this.factory();
        this.graph = createGraph(context, this.active, !this.musicMuted, !this.sfxMuted, !this.voiceMuted);
      } catch {
        if (context && context.state !== 'closed') void context.close().catch(() => {});
        return;
      }
    }
    const wasMuted = this.muted;
    this.muted = muted;
    const context = this.graph?.context;
    if (!muted && context?.state === 'suspended') void context.resume().catch(() => {});
    this.syncGain(muted && !wasMuted);
  }

  update({ nowMs, pulseBpm, deltaBpm, sector, predatorState, predatorDist, levelId, playerPos, predatorPos, active }: HydrophoneUpdate): number {
    if (this.disposed) return 0;
    this.active = active;
    this.syncGain();
    const hasPulse = active && Number.isFinite(nowMs) && pulseBpm !== null && Number.isFinite(pulseBpm) && pulseBpm > 0;
    if (!hasPulse || nowMs < this.lastBeat) this.lastBeat = -Infinity;
    const beat = hasPulse && nowMs - this.lastBeat >= 60_000 / Math.max(40, Math.min(160, pulseBpm));
    if (beat) this.lastBeat = nowMs;
    const sinceBeat = nowMs - this.lastBeat;
    const stressed = (deltaBpm ?? 0) >= 8;
    const hudPulse = hasPulse && stressed
      ? Math.max(0, 1 - sinceBeat / 110,
        sinceBeat >= HEART_DUB_DELAY_MS ? 0.76 * (1 - (sinceBeat - HEART_DUB_DELAY_MS) / 100) : 0)
      : 0;
    const graph = this.runningGraph();
    if (!this.audible || !graph || !Number.isFinite(nowMs)) {
      graph?.music?.update({ nowMs, sector, predatorState, predatorDist, deltaBpm, active: false });
      return hudPulse;
    }
    const at = graph.context.currentTime;

    if (graph.mix && playerPos && predatorPos) {
      graph.mix.setPredatorPosition(
        predatorPos.x - playerPos.x,
        (predatorPos.z ?? 0) - (playerPos.z ?? 0),
        predatorPos.y - playerPos.y,
      );
    }
    // 700 ms silence-as-a-scare right before a close-range Leviathan lunge
    const crossingLunge = predatorState === 'HUNT' && predatorDist < 85 && Number.isFinite(this.lastPredatorDist) && this.lastPredatorDist >= 85;
    this.lastPredatorDist = predatorDist;
    if (crossingLunge && nowMs - this.lastSilenceScare >= 12_000) {
      this.lastSilenceScare = nowMs;
      this.silenceScareUntil = nowMs + SILENCE_SCARE_MS;
      graph.music?.duckForScare(SILENCE_SCARE_MS);
      if (graph.mix) graph.mix.waterGain.gain.setTargetAtTime(0.0001, at, 0.015);
    } else if (graph.mix && nowMs >= this.silenceScareUntil) {
      graph.mix.waterGain.gain.setTargetAtTime(this.sfxMuted ? 0.0001 : 0.08, at, 0.08);
    }
    if (graph.mix && !this.sfxMuted && nowMs >= this.silenceScareUntil && nowMs - this.lastBubble >= 3400) {
      this.lastBubble = nowMs;
      this.play(graph, at, { from: 520, to: 1180, seconds: 0.075, peak: 0.025, attack: 0.008, filter: { type: 'bandpass', hz: 900, q: 4 } });
    }
    graph.music?.update({ nowMs, sector, predatorState, predatorDist, deltaBpm, pulseBpm, levelId, active: true });

    if (beat) {
      const intensity = stressed ? 1.25 + Math.min(0.65, ((deltaBpm ?? 8) - 8) * 0.08) : 1;
      const filter: FilterSpec | undefined = stressed ? { type: 'lowpass', hz: 114, q: 0.7 } : undefined;
      this.play(graph, at, { from: 62, to: 38, seconds: 0.14, peak: 0.038 * intensity, filter });
      this.play(graph, at, { from: 52, to: 34, seconds: 0.12, peak: 0.023 * intensity, delay: HEART_DUB_DELAY_MS / 1000, filter });
    }

    const click = CLICK_MODES[predatorState];
    if (Number.isFinite(predatorDist) && predatorDist < click.range) {
      const distance = Math.max(0, Math.min(1, predatorDist / click.scale));
      if (nowMs - this.lastClick >= click.minMs + distance * (click.maxMs - click.minMs)) {
        const hz = 2350 - distance * 430;
        const peak = predatorState === 'RETREAT' ? click.peak * (1 - distance * 0.75) : click.peak;
        this.play(graph, at, {
          from: hz, to: Math.max(1850, hz - 180), seconds: 0.022, peak: graph.mix ? peak * 2.4 : peak, attack: 0.002,
          filter: { type: 'bandpass', hz, q: 2.2 },
        }, 'sfx', (graph.mix?.predatorPanner as unknown as GainNodeLike) ?? graph.master);
        this.lastClick = nowMs;
      }
    }

    if (this.lastGroan === -Infinity) this.lastGroan = nowMs;
    if (nowMs - this.lastGroan >= GROAN_MS[sector]) {
      const filter: FilterSpec = { type: 'bandpass', hz: 210, q: 3.6 };
      this.play(graph, at, { from: 66, to: 52, seconds: 1.05, peak: 0.046, attack: 0.24, wave: 'sawtooth', filter });
      this.play(graph, at, { from: 71, to: 55, seconds: 1.05, peak: 0.034, attack: 0.34, wave: 'triangle', filter });
      this.lastGroan = nowMs;
    }
    return hudPulse;
  }

  triggerPing(deep = false): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    if (graph.assets.playSfx(deep ? 'deep_echo_ping' : 'sonar_ping')) return;
    const at = graph.context.currentTime;
    if (deep) this.play(graph, at, { from: 275, to: 112, seconds: 0.55, peak: 0.08 });
    const ping = { from: 780, to: 500, seconds: 0.29, peak: 0.058 };
    this.play(graph, at, ping);
    this.play(graph, at, { from: 1560, to: 1000, seconds: 0.22, peak: 0.013 });
    this.play(graph, at, { ...ping, delay: 0.26, peak: ping.peak * 0.42, filter: { type: 'lowpass', hz: 780 } });
    this.play(graph, at, { ...ping, delay: 0.56, peak: ping.peak * 0.19, filter: { type: 'lowpass', hz: 500 } });
  }

  triggerCabinNoise(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
    const filter: FilterSpec = { type: 'bandpass', hz: 550, q: 1.4 };
    this.play(graph, at, { from: 440, to: 660, seconds: 0.1, peak: 0.04, attack: 0.009, filter });
    this.play(graph, at, { from: 520, to: 360, seconds: 0.14, peak: 0.032, attack: 0.008, delay: 0.095, filter });
  }

  triggerHullImpact(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
    this.play(graph, at, {
      from: 315, to: 142, seconds: 0.13, peak: 0.13, attack: 0.004, wave: 'sawtooth',
      filter: { type: 'bandpass', hz: 390, q: 1.85 },
    });
    this.play(graph, at, { from: 92, to: 39, seconds: 0.29, peak: 0.12, attack: 0.008, delay: 0.015, wave: 'triangle' });
  }

  triggerOxygenPickup(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
    for (const [i, hz] of [520, 690, 930].entries()) {
      this.play(graph, at, { from: hz, to: hz * 1.04, seconds: 0.22, peak: 0.036, attack: 0.012, delay: i * 0.065 });
    }
  }

  playKeyClick(kind: KeyClickKind): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    if (kind !== 'error' && graph.assets.playSfx(`key_${kind}`, 0.16)) return;
    const at = graph.context.currentTime;
    if (kind === 'switch') {
      this.play(graph, at, {
        from: 1420, to: 760, seconds: 0.024, peak: 0.032, attack: 0.002, wave: 'triangle',
        filter: { type: 'bandpass', hz: 1400, q: 2.4 },
      });
      this.play(graph, at, { from: 420, to: 210, seconds: 0.028, peak: 0.018, attack: 0.003, delay: 0.008 });
    } else if (kind === 'steer') {
      this.play(graph, at, {
        from: 520, to: 260, seconds: 0.028, peak: 0.02, attack: 0.003, wave: 'triangle',
        filter: { type: 'bandpass', hz: 480, q: 2.0 },
      });
    } else if (kind === 'boost') {
      this.play(graph, at, {
        from: 340, to: 145, seconds: 0.065, peak: 0.044, attack: 0.004, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 310, q: 1.8 },
      });
      this.play(graph, at, { from: 86, to: 52, seconds: 0.095, peak: 0.04, attack: 0.008, delay: 0.01, wave: 'triangle' });
    } else {
      const filter: FilterSpec = { type: 'lowpass', hz: 420 };
      this.play(graph, at, { from: 220, to: 165, seconds: 0.075, peak: 0.034, attack: 0.004, wave: 'square', filter });
      this.play(graph, at, { from: 190, to: 140, seconds: 0.08, peak: 0.026, attack: 0.004, delay: 0.07, wave: 'square', filter });
    }
  }

  playThrusterPulse(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
    this.play(graph, at, {
      from: 96, to: 58, seconds: 0.14, peak: 0.042, attack: 0.016, wave: 'triangle',
      filter: { type: 'lowpass', hz: 210 },
    });
    this.play(graph, at, {
      from: 240, to: 160, seconds: 0.12, peak: 0.018, attack: 0.012, delay: 0.015, wave: 'sawtooth',
      filter: { type: 'bandpass', hz: 220, q: 1.6 },
    });
  }

  playTorpedoLaunch(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    if (graph.assets.playSfx('torpedo_launch')) return;
    const at = graph.context.currentTime;
    this.play(graph, at, {
      from: 1280, to: 420, seconds: 0.13, peak: 0.055, attack: 0.006, wave: 'sawtooth',
      filter: { type: 'bandpass', hz: 920, q: 1.6 },
    });
    this.play(graph, at, { from: 115, to: 42, seconds: 0.16, peak: 0.095, attack: 0.006, wave: 'triangle' });
    this.play(graph, at, {
      from: 640, to: 260, seconds: 0.38, peak: 0.042, attack: 0.018, delay: 0.045, wave: 'sine',
      filter: { type: 'lowpass', hz: 760 },
    });
  }

  playExplosion(intensity = 1): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const scale = Math.max(0.3, Math.min(1.5, Number.isFinite(intensity) ? intensity : 1));
    if (graph.assets.playSfx('explosion', 0.4 * scale)) return;
    const at = graph.context.currentTime;
    this.play(graph, at, { from: 98, to: 24, seconds: 0.54, peak: 0.15 * scale, attack: 0.007, wave: 'triangle' });
    this.play(graph, at, {
      from: 380, to: 72, seconds: 0.36, peak: 0.095 * scale, attack: 0.005, delay: 0.012, wave: 'sawtooth',
      filter: { type: 'bandpass', hz: 260, q: 1.3 },
    });
    this.play(graph, at, {
      from: 165, to: 48, seconds: 0.42, peak: 0.048 * scale, attack: 0.024, delay: 0.16, wave: 'triangle',
      filter: { type: 'lowpass', hz: 220 },
    });
  }

  playFlareDeploy(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    if (graph.assets.playSfx('flare_hiss')) return;
    const at = graph.context.currentTime;
    this.play(graph, at, {
      from: 680, to: 210, seconds: 0.045, peak: 0.052, attack: 0.003, wave: 'triangle',
      filter: { type: 'bandpass', hz: 620, q: 2.0 },
    });
    const sizzle: FilterSpec = { type: 'highpass', hz: 1600 };
    this.play(graph, at, { from: 2450, to: 1750, seconds: 0.34, peak: 0.026, attack: 0.014, delay: 0.03, wave: 'sawtooth', filter: sizzle });
    this.play(graph, at, { from: 3100, to: 2300, seconds: 0.28, peak: 0.018, attack: 0.018, delay: 0.05, wave: 'sawtooth', filter: sizzle });
  }

  playSalvagePickup(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
    for (const [i, hz] of [587.33, 880, 1174.66].entries()) {
      this.play(graph, at, {
        from: hz, to: hz * 1.01, seconds: 0.28, peak: i === 2 ? 0.028 : 0.042,
        attack: 0.01, delay: i * 0.082, wave: i === 0 ? 'triangle' : 'sine',
      });
    }
  }

  playCacheUnlock(): void {
    const graph = this.runningGraph();
    if (this.audible && graph && !graph.assets.playSfx('crystal_unlock')) this.playSalvagePickup();
  }

  playLockCue(kind: 'charge' | 'open' | 'fail'): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph || this.sfxMuted) return;
    graph.assets.playSfx(`lock_${kind}`, kind === 'open' ? 0.42 : 0.34);
  }

  playLeviathanBreath(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph || this.sfxMuted) return;
    graph.assets.playSfx('leviathan_breath', 0.48);
  }

  playScareStinger(type: ScareStingerType): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph || this.sfxMuted) return;
    const at = graph.context.currentTime;
    graph.music?.duckForScare(SCARE_DUCK_MS[type]);
    if (type === 'ambush' && graph.assets.playSfx('leviathan_roar', 0.45)) return;
    if (type === 'silhouette' && graph.assets.playSfx('hull_groan', 0.42)) return;
    if (type === 'ambush') {
      this.play(graph, at, {
        from: 1180, to: 1720, seconds: 0.42, peak: 0.068, attack: 0.012, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 1450, q: 3.2 },
      });
      this.play(graph, at, {
        from: 835, to: 1240, seconds: 0.46, peak: 0.052, attack: 0.016, delay: 0.02, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 1080, q: 2.8 },
      });
      this.play(graph, at, { from: 86, to: 26, seconds: 0.52, peak: 0.14, attack: 0.008, wave: 'triangle' });
    } else if (type === 'silhouette') {
      this.play(graph, at, { from: 68, to: 22, seconds: 0.78, peak: 0.12, attack: 0.04, wave: 'sine' });
      this.play(graph, at, {
        from: 310, to: 215, seconds: 0.62, peak: 0.044, attack: 0.06, delay: 0.09, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 290, q: 4.0 },
      });
    } else {
      this.play(graph, at, {
        from: 120, to: 54, seconds: 0.16, peak: 0.064, attack: 0.006, wave: 'square',
        filter: { type: 'bandpass', hz: 180, q: 2.2 },
      });
      this.play(graph, at, {
        from: 980, to: 240, seconds: 0.032, peak: 0.048, attack: 0.002, delay: 0.018, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 740, q: 1.9 },
      });
      this.play(graph, at, { from: 55, to: 60, seconds: 0.34, peak: 0.04, attack: 0.05, delay: 0.24, wave: 'triangle' });
    }
  }

  triggerOutcome(outcome: DiveOutcome): void {
    const graph = this.runningGraph();
    if (!graph || outcome === 'ABORTED') return;
    const at = graph.context.currentTime;
    if (!this.audible) {
      hold(graph.master.gain, at);
      graph.master.gain.setTargetAtTime(1, at, RAMP);
      graph.master.gain.setTargetAtTime(0, at + (outcome === 'EXTRACTED' ? 0.68 : 0.58), RAMP);
    }
    if (outcome === 'EXTRACTED') {
      for (const [i, hz] of [440, 660, 880].entries()) {
        this.play(graph, at, { from: hz, to: hz, seconds: 0.42, peak: 0.042, delay: i * 0.12, wave: 'triangle' });
      }
    } else {
      this.play(graph, at, {
        from: 118, to: 34, seconds: 0.47, peak: 0.14, attack: 0.009, wave: 'sawtooth',
        filter: { type: 'bandpass', hz: 195, q: 1.7 },
      });
      this.play(graph, at, { from: 84, to: 28, seconds: 0.53, peak: 0.13, delay: 0.038, wave: 'triangle' });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.muted = true;
    this.audible = false;
    for (const voice of this.voices) {
      stop(voice.oscillator);
      this.release(voice);
    }
    const graph = this.graph;
    this.graph = null;
    if (!graph) return;
    graph.music?.dispose();
    graph.mix?.dispose();
    graph.assets.dispose();
    stop(graph.oscillator);
    for (const node of [graph.oscillator, graph.filter, graph.bed, graph.master]) node.disconnect();
    graph.radio?.disconnect();
    if (graph.context.state !== 'closed') void graph.context.close().catch(() => {});
  }

  private runningGraph() {
    return !this.muted && this.graph?.context.state === 'running' ? this.graph : null;
  }

  private syncGain(force = false) {
    const audible = this.active && !this.muted;
    if (!this.graph || (!force && audible === this.audible)) return;
    this.audible = audible;
    const { context, master, bed, assets } = this.graph;
    const now = context.currentTime;
    hold(master.gain, now);
    master.gain.setTargetAtTime(audible ? 1 : 0, now, RAMP);
    hold(bed.gain, now);
    bed.gain.setTargetAtTime(audible && !this.sfxMuted ? BED_GAIN : 0, now, RAMP);
    if (audible) return;
    this.lastBeat = this.lastClick = this.lastGroan = -Infinity;
    assets.cancelRadio();
    assets.stopEffects();
    this.fadeVoices(now);
  }

  private fadeVoices(now: number, channel?: Voice['channel']): void {
    for (const voice of this.voices) {
      if (channel && voice.channel !== channel) continue;
      hold(voice.gain.gain, now);
      voice.gain.gain.setTargetAtTime(FLOOR, now, RAMP);
      voice.end = Math.min(voice.end, voice.start > now ? now : now + RAMP * 5);
      stop(voice.oscillator, voice.end);
      if (voice.start > now) this.release(voice);
    }
  }

  private play({ context, master }: AudioGraph, at: number, tone: Tone, channel: Voice['channel'] = 'sfx', destination = master) {
    if (channel === 'sfx' && this.sfxMuted) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = at + (tone.delay ?? 0);
    const end = start + tone.seconds;
    const filter = tone.filter ? makeFilter(context, tone.filter, start) : null;
    oscillator.type = tone.wave ?? 'sine';
    oscillator.frequency.setValueAtTime(tone.from, start);
    if (tone.to !== tone.from) oscillator.frequency.exponentialRampToValueAtTime(tone.to, start + tone.seconds * 0.8);
    gain.gain.setValueAtTime(FLOOR, at);
    if (start > at) gain.gain.setValueAtTime(FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(tone.peak, start + (tone.attack ?? 0.02));
    gain.gain.exponentialRampToValueAtTime(FLOOR, end);
    oscillator.connect(filter ?? gain);
    filter?.connect(gain);
    gain.connect(destination);
    const voice = { oscillator, gain, filter, start, end, channel };
    this.voices.add(voice);
    oscillator.onended = () => this.release(voice);
    oscillator.start(start);
    oscillator.stop(end);
    return voice;
  }

  private release(voice: Voice) {
    if (!this.voices.delete(voice)) return;
    const { oscillator, gain, filter } = voice;
    oscillator.onended = null;
    oscillator.disconnect();
    gain.disconnect();
    filter?.disconnect();
  }
}
