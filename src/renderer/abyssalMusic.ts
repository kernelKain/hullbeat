import type { PredatorState } from '../shared/contracts';
import type { AudioAssetBank, MUSIC_STEMS, SampleHandle } from './audioAssets';
import type { AudioContextLike } from './starterAudio';

export interface AbyssalMusicUpdate {
  nowMs: number;
  sector: 1 | 2 | 3;
  predatorState: PredatorState;
  predatorDist: number;
  deltaBpm: number | null;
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
const EXPLORATION_GAIN = 0.032;
const TENSION_GAIN = 0.045;
const HUNT_GAIN = 0.024;
const SECTOR_TENSION_FLOOR: Record<1 | 2 | 3, number> = { 1: 0, 2: 0.18, 3: 0.35 };
const OSTINATO_NOTES = [73.42, 77.78, 73.42, 65.41]; // D2, Eb2, D2, C2 (D-Phrygian)
const WHALE_NOTES = [146.83, 155.56, 220, 174.61]; // D3, Eb3, A3, F3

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
      this.studio = { exploration: stem('ambient_deep'), tension: stem('tension_pulse'), hunt: stem('hunt_climax') };
    }

    this.explorationFilter = context.createBiquadFilter();
    this.explorationFilter.type = 'lowpass';
    this.explorationFilter.frequency.setValueAtTime(145, at);
    setQ(this.explorationFilter, 2.4, at);
    this.explorationFilter.connect(this.explorationGain);

    this.huntFilter = context.createBiquadFilter();
    this.huntFilter.type = 'lowpass';
    this.huntFilter.frequency.setValueAtTime(320, at);
    setQ(this.huntFilter, 1.8, at);
    this.huntFilter.connect(this.huntGain);

    // Layer 1: D-Phrygian sub-bass drone (D1, A1, Eb2)
    const droneSpecs: Array<{ hz: number; wave: OscillatorType; target: FilterNodeLike }> = [
      { hz: 36.71, wave: 'sine', target: this.explorationFilter },
      { hz: 55, wave: 'triangle', target: this.explorationFilter },
      { hz: 77.78, wave: 'triangle', target: this.explorationFilter },
      // Layer 3: Dissonant tritone string swell (D2 + Ab2)
      { hz: 73.42, wave: 'sawtooth', target: this.huntFilter },
      { hz: 103.83, wave: 'sawtooth', target: this.huntFilter },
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

    // 0.07 Hz breathing low-pass sweep on the D-Phrygian drone
    const breathHz = 145 + 55 * Math.sin(2 * Math.PI * LFO_HZ * (input.nowMs / 1000));
    this.explorationFilter.frequency.setTargetAtTime(breathHz, at, 0.12);

    const studioExploration = this.mixLayer('exploration', this.explorationGain, EXPLORATION_GAIN, at);
    const studioTension = this.mixLayer('tension', this.tensionGain, TENSION_GAIN, at);
    const studioHunt = this.mixLayer('hunt', this.huntGain, HUNT_GAIN, at);

    if (this.isDucked()) return;

    // Periodic echoing abyssal bell / whale harmonic overtones
    if (studioExploration || this.lastWhaleMs === -Infinity) this.lastWhaleMs = input.nowMs;
    else if (input.nowMs - this.lastWhaleMs >= WHALE_MS) {
      const hz = WHALE_NOTES[this.whaleStep % WHALE_NOTES.length]!;
      this.whaleStep += 1;
      this.spawnVoice(this.explorationGain, at, hz, hz * 0.96, 1.35, 0.022, 0.22, 'sine', { hz: 420, q: 1.5 });
      this.spawnVoice(this.explorationGain, at + 0.42, hz * 1.5, hz * 1.44, 1.1, 0.009, 0.18, 'sine', { hz: 360, q: 1.2 });
      this.lastWhaleMs = input.nowMs;
    }

    // Layer 2: 110 BPM muted sonar-pulse D-Phrygian ostinato
    if (!studioTension && this.levels.tension > 0.05 && input.nowMs - this.lastOstinatoMs >= OSTINATO_MS) {
      const note = OSTINATO_NOTES[this.ostinatoStep % OSTINATO_NOTES.length]!;
      this.ostinatoStep += 1;
      this.spawnVoice(this.tensionGain, at, note, note * 0.98, 0.26, 0.45, 0.014, 'triangle', { hz: 240, q: 1.8 });
      this.lastOstinatoMs = input.nowMs;
    }

    // Layer 3: Driving low-tom heartbeat percussion on hunt/panic
    if (!studioHunt && this.levels.hunt > 0.15 && input.nowMs - this.lastTomMs >= OSTINATO_MS) {
      this.spawnVoice(this.huntGain, at, 88, 42, 0.18, 0.65, 0.006, 'sine', { hz: 190, q: 1.4 });
      this.spawnVoice(this.huntGain, at + 0.17, 74, 38, 0.14, 0.42, 0.006, 'sine', { hz: 170, q: 1.2 });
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
