import type { LevelId } from '../engine/campaign';
import type { PredatorState } from '../shared/contracts';
import { heartbeatToTempoBpm, LEVEL_PALETTES } from './audioMix';
import type { AudioAssetBank, MUSIC_STEMS, SampleHandle } from './audioAssets';
import type { AudioContextLike } from './starterAudio';

export interface AbyssalMusicUpdate {
  nowMs: number;
  sector: 1 | 2 | 3;
  predatorState: PredatorState;
  predatorDist: number;
  deltaBpm: number | null;
  pulseBpm?: number | null;
  levelId?: LevelId;
  active: boolean;
}

export interface AbyssalLayerLevels {
  exploration: number;
  tension: number;
  hunt: number;
}

type NodeLike = AudioContextLike['destination'];
type GainNodeLike = ReturnType<AudioContextLike['createGain']>;
type FilterNodeLike = ReturnType<AudioContextLike['createBiquadFilter']>;
type OscillatorLike = ReturnType<AudioContextLike['createOscillator']>;
type AudioParamLike = GainNodeLike['gain'] & { cancelAndHoldAtTime?(at: number): unknown };

interface TransientVoice {
  oscillator: OscillatorLike;
  gain: GainNodeLike;
  filter: FilterNodeLike | null;
  start: number;
  end: number;
}

type StudioLayer = { id: keyof typeof MUSIC_STEMS; gain: GainNodeLike; sample: SampleHandle | null };

const FLOOR = 0.0001;
const BUS_RAMP = 0.045;
const LAYER_RAMP = 0.18;
const SCARE_RAMP = 0.022;
const LFO_HZ = 0.07;
const OSTINATO_MS = 60_000 / 110;
const WHALE_MS = 7400;
const EXPLORATION_GAIN = 0.14;
const TENSION_GAIN = 0.20;
const HUNT_GAIN = 0.24;
const SECTOR_TENSION_FLOOR: Record<1 | 2 | 3, number> = { 1: 0, 2: 0.18, 3: 0.35 };
const DEFAULT_PALETTE = LEVEL_PALETTES[1];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function hold(param: AudioParamLike, at: number): void {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at);
  else param.cancelScheduledValues(at);
}

function stopOsc(osc: OscillatorLike, at?: number): void {
  try { osc.stop(at); } catch { /* Oscillator may already be stopped. */ }
}

function setQ(filter: FilterNodeLike, q: number, at: number): void {
  (filter as FilterNodeLike & { Q?: AudioParamLike }).Q?.setValueAtTime(q, at);
}

export function computeAbyssalLayers(input: Omit<AbyssalMusicUpdate, 'nowMs'>): AbyssalLayerLevels {
  if (!input.active) return { exploration: 0, tension: 0, hunt: 0 };
  const proximity = Number.isFinite(input.predatorDist) ? clamp01((280 - input.predatorDist) / 220) : 0;
  const stateTension = input.predatorState === 'HUNT' ? 1 : input.predatorState === 'INVESTIGATE_ECHO' ? 0.65 : 0;
  const tension = clamp01(Math.max(SECTOR_TENSION_FLOOR[input.sector], proximity, stateTension));

  const chaseHunt = input.predatorState === 'HUNT' ? 0.85 + proximity * 0.15 : 0;
  const panicHunt = input.deltaBpm !== null && Number.isFinite(input.deltaBpm) && input.deltaBpm > 10
    ? clamp01((input.deltaBpm - 10) / 14) * 0.85
    : 0;
  const hunt = clamp01(Math.max(chaseHunt, panicHunt));
  return { exploration: 1, tension, hunt };
}

export class AbyssalMusic {
  private enabled = true;
  private active = false;
  private currentLevel: LevelId = 1;
  private busAudible = false;
  private disposed = false;
  private lastNowMs = 0;
  private duckUntilMs = -Infinity;
  private lastWhaleMs = -Infinity;
  private lastOstinatoMs = -Infinity;
  private lastTomMs = -Infinity;
  private ostinatoStep = 0;
  private whaleStep = 0;
  private levels: AbyssalLayerLevels = { exploration: 0, tension: 0, hunt: 0 };
  private readonly voices = new Set<TransientVoice>();

  private readonly bus: GainNodeLike;
  private readonly explorationGain: GainNodeLike;
  private readonly tensionGain: GainNodeLike;
  private readonly huntGain: GainNodeLike;
  private readonly explorationFilter: FilterNodeLike;
  private readonly huntFilter: FilterNodeLike;
  private readonly drones: OscillatorLike[];
  private readonly studio?: Record<keyof AbyssalLayerLevels, StudioLayer>;
  private studioStart?: number;

  constructor(private readonly context: AudioContextLike, destination: NodeLike, private readonly assets?: Pick<AudioAssetBank, 'playStem'>) {
    const at = context.currentTime;
    this.bus = context.createGain();
    this.explorationGain = context.createGain();
    this.tensionGain = context.createGain();
    this.huntGain = context.createGain();
    this.bus.gain.setValueAtTime(0, at);
    this.explorationGain.gain.setValueAtTime(0, at);
    this.tensionGain.gain.setValueAtTime(0, at);
    this.huntGain.gain.setValueAtTime(0, at);

    this.bus.connect(destination);
    this.explorationGain.connect(this.bus);
    this.tensionGain.connect(this.bus);
    this.huntGain.connect(this.bus);

    if (assets) {
      const stem = (id: StudioLayer['id']): StudioLayer => {
        const gain = context.createGain();
        gain.gain.setValueAtTime(0, at);
        gain.connect(this.bus);
        return { id, gain, sample: null };
      };
      this.studio = { exploration: stem('explore_l1'), tension: stem('dont_look_drone'), hunt: stem('hunt_l1') };
    }

    this.explorationFilter = context.createBiquadFilter();
    this.explorationFilter.type = 'lowpass';
    this.explorationFilter.frequency.setValueAtTime(960, at);
    setQ(this.explorationFilter, 1.4, at);
    this.explorationFilter.connect(this.explorationGain);

    this.huntFilter = context.createBiquadFilter();
    this.huntFilter.type = 'lowpass';
    this.huntFilter.frequency.setValueAtTime(1850, at);
    setQ(this.huntFilter, 1.8, at);
    this.huntFilter.connect(this.huntGain);

    // Layer 1: Harmonic mid-range abyssal pad (>200 Hz so it survives laptop speakers)
    const [p0, p1, p2] = DEFAULT_PALETTE.padHz;
    const droneSpecs: Array<{ hz: number; wave: OscillatorType; target: FilterNodeLike }> = [
      { hz: p0, wave: 'triangle', target: this.explorationFilter },
      { hz: p1, wave: 'sine', target: this.explorationFilter },
      { hz: p2, wave: 'triangle', target: this.explorationFilter },
      // Layer 3: Dissonant tritone harmonic swell (>250 Hz)
      { hz: p0, wave: 'sawtooth', target: this.huntFilter },
      { hz: Number((p0 * Math.SQRT2).toFixed(2)), wave: 'sawtooth', target: this.huntFilter },
    ];
    this.drones = droneSpecs.map(({ hz, wave, target }) => {
      const osc = context.createOscillator();
      osc.type = wave;
      osc.frequency.setValueAtTime(hz, at);
      osc.connect(target);
      osc.start(at);
      return osc;
    });
  }

  isMusicEnabled(): boolean { return this.enabled; }

  getLayerLevels(): AbyssalLayerLevels { return { ...this.levels }; }

  isDucked(): boolean { return this.lastNowMs < this.duckUntilMs; }

  setMusicEnabled(enabled: boolean): void {
    if (this.disposed || this.enabled === enabled) return;
    this.enabled = enabled;
    const at = this.context.currentTime;
    this.syncBus(at);
    if (!enabled) this.fadeVoices(at);
  }

  duckForScare(durationMs: number): void {
    if (this.disposed || !Number.isFinite(durationMs) || durationMs <= 0) return;
    this.duckUntilMs = Math.max(this.duckUntilMs, this.lastNowMs + durationMs);
    this.syncBus(this.context.currentTime, true);
  }

  update(input: AbyssalMusicUpdate): void {
    if (this.disposed || !Number.isFinite(input.nowMs)) return;
    this.lastNowMs = input.nowMs;
    this.active = input.active;
    this.levels = computeAbyssalLayers(input);
    const at = this.context.currentTime;

    this.syncBus(at);
    if (!this.active || !this.enabled || this.context.state !== 'running') {
      if (!this.active) {
        this.lastWhaleMs = this.lastOstinatoMs = this.lastTomMs = -Infinity;
        this.fadeVoices(at);
      }
      return;
    }

    const palette = LEVEL_PALETTES[input.levelId ?? 1];
    if (input.levelId && input.levelId !== this.currentLevel) {
      this.currentLevel = input.levelId;
      if (this.studio) {
        const nextExp = (`explore_l${input.levelId}`) as keyof typeof MUSIC_STEMS;
        const nextHunt = (`hunt_l${input.levelId}`) as keyof typeof MUSIC_STEMS;
        if (this.studio.exploration.id !== nextExp) {
          this.studio.exploration.sample?.stop();
          this.studio.exploration.sample = null;
          this.studio.exploration.id = nextExp;
        }
        if (this.studio.hunt.id !== nextHunt) {
          this.studio.hunt.sample?.stop();
          this.studio.hunt.sample = null;
          this.studio.hunt.id = nextHunt;
        }
      }
      const [h0, h1, h2] = palette.padHz;
      this.drones[0]?.frequency.setTargetAtTime(h0, at, 0.25);
      this.drones[1]?.frequency.setTargetAtTime(h1, at, 0.25);
      this.drones[2]?.frequency.setTargetAtTime(h2, at, 0.25);
      this.drones[3]?.frequency.setTargetAtTime(h0, at, 0.25);
      this.drones[4]?.frequency.setTargetAtTime(Number((h0 * Math.SQRT2).toFixed(2)), at, 0.25);
    }
    const tempoBpm = heartbeatToTempoBpm(input.pulseBpm, palette.baseBpm);
    const beatMs = 60_000 / tempoBpm;

    // 0.07 Hz breathing low-pass sweep above 600 Hz for audible harmonics on laptop speakers
    const breathHz = 960 + 320 * Math.sin(2 * Math.PI * LFO_HZ * (input.nowMs / 1000));
    this.explorationFilter.frequency.setTargetAtTime(breathHz, at, 0.12);

    const studioExploration = this.mixLayer('exploration', this.explorationGain, EXPLORATION_GAIN, at);
    const studioTension = this.mixLayer('tension', this.tensionGain, TENSION_GAIN, at);
    const studioHunt = this.mixLayer('hunt', this.huntGain, HUNT_GAIN, at);

    if (this.isDucked()) return;

    // Periodic echoing abyssal harmonic bell overtones (>260 Hz)
    if (studioExploration || this.lastWhaleMs === -Infinity) this.lastWhaleMs = input.nowMs;
    else if (input.nowMs - this.lastWhaleMs >= Math.min(WHALE_MS, beatMs * 6)) {
      const hz = palette.scaleHz[this.whaleStep % palette.scaleHz.length]!;
      this.whaleStep += 1;
      this.spawnVoice(this.explorationGain, at, hz, hz * 0.99, 1.35, 0.34, 0.18, 'triangle', { hz: 1600, q: 1.3 });
      this.spawnVoice(this.explorationGain, at + 0.38, hz * 1.5, hz * 1.48, 1.1, 0.18, 0.14, 'sine', { hz: 1900, q: 1.1 });
      this.lastWhaleMs = input.nowMs;
    }

    // Layer 2: Heartbeat-tempo sonar-pulse ostinato in the level scale
    if (!studioTension && this.levels.tension > 0.05 && input.nowMs - this.lastOstinatoMs >= beatMs) {
      const note = palette.scaleHz[this.ostinatoStep % palette.scaleHz.length]!;
      this.ostinatoStep += 1;
      this.spawnVoice(this.tensionGain, at, note, note * 0.985, 0.24, 0.55, 0.012, 'sawtooth', { hz: 1400, q: 1.6 });
      this.lastOstinatoMs = input.nowMs;
    }

    // Layer 3: Driving mid-range hunt stabs & heartbeat percussion synced to player BPM (60-140)
    if (!studioHunt && this.levels.hunt > 0.15 && input.nowMs - this.lastTomMs >= beatMs * 0.5) {
      const root = palette.scaleHz[0]!;
      this.spawnVoice(this.huntGain, at, root, root * 0.72, 0.18, 0.72, 0.005, 'sawtooth', { hz: 1850, q: 1.4 });
      this.spawnVoice(this.huntGain, at + 0.14, root * 1.414, root * 1.15, 0.14, 0.48, 0.005, 'triangle', { hz: 2200, q: 1.2 });
      this.lastTomMs = input.nowMs;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const voice of this.voices) {
      stopOsc(voice.oscillator);
      this.releaseVoice(voice);
    }
    for (const osc of this.drones) {
      stopOsc(osc);
      osc.disconnect();
    }
    if (this.studio) {
      for (const { sample, gain } of Object.values(this.studio)) {
        sample?.stop();
        gain.disconnect();
      }
    }
    for (const node of [
      this.explorationFilter, this.huntFilter,
      this.explorationGain, this.tensionGain, this.huntGain, this.bus,
    ]) {
      node.disconnect();
    }
  }

  private mixLayer(key: keyof AbyssalLayerLevels, procedural: GainNodeLike, level: number, at: number): boolean {
    const studio = this.studio?.[key];
    const target = this.levels[key] * level;
    if (studio && this.assets) {
      this.studioStart ??= at;
      studio.sample ??= this.assets.playStem(studio.id, studio.gain, at - this.studioStart);
      studio.gain.gain.setTargetAtTime(studio.sample ? target * 2 : 0, at, LAYER_RAMP);
    }
    procedural.gain.setTargetAtTime(studio?.sample ? 0 : target, at, LAYER_RAMP);
    return Boolean(studio?.sample);
  }

  private syncBus(at: number, force = false): void {
    const audible = this.active && this.enabled && !this.isDucked();
    if (!force && audible === this.busAudible) return;
    this.busAudible = audible;
    hold(this.bus.gain, at);
    this.bus.gain.setTargetAtTime(audible ? 1 : 0, at, audible ? BUS_RAMP : SCARE_RAMP);
  }

  private fadeVoices(at: number): void {
    for (const voice of this.voices) {
      hold(voice.gain.gain, at);
      voice.gain.gain.setTargetAtTime(FLOOR, at, SCARE_RAMP);
      voice.end = Math.min(voice.end, voice.start > at ? at : at + SCARE_RAMP * 5);
      stopOsc(voice.oscillator, voice.end);
      if (voice.start > at) this.releaseVoice(voice);
    }
  }

  private spawnVoice(
    target: GainNodeLike,
    start: number,
    fromHz: number,
    toHz: number,
    seconds: number,
    peak: number,
    attack: number,
    wave: OscillatorType,
    filterSpec?: { hz: number; q: number },
  ): void {
    const at = this.context.currentTime;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    let filter: FilterNodeLike | null = null;
    if (filterSpec) {
      filter = this.context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(filterSpec.hz, start);
      setQ(filter, filterSpec.q, start);
    }
    const end = start + seconds;
    oscillator.type = wave;
    oscillator.frequency.setValueAtTime(fromHz, start);
    if (toHz !== fromHz) oscillator.frequency.exponentialRampToValueAtTime(toHz, start + seconds * 0.82);
    gain.gain.setValueAtTime(FLOOR, at);
    if (start > at) gain.gain.setValueAtTime(FLOOR, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + attack);
    gain.gain.exponentialRampToValueAtTime(FLOOR, end);
    oscillator.connect(filter ?? gain);
    filter?.connect(gain);
    gain.connect(target);
    const voice: TransientVoice = { oscillator, gain, filter, start, end };
    this.voices.add(voice);
    oscillator.onended = () => this.releaseVoice(voice);
    oscillator.start(start);
    oscillator.stop(end);
  }

  private releaseVoice(voice: TransientVoice): void {
    if (!this.voices.delete(voice)) return;
    voice.oscillator.onended = null;
    voice.oscillator.disconnect();
    voice.gain.disconnect();
    voice.filter?.disconnect();
  }
}
