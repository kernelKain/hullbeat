import type { DiveOutcome, PredatorState } from '../shared/contracts';
import type { AudioContextLike } from './starterAudio';

export interface HydrophoneUpdate {
  nowMs: number;
  pulseBpm: number | null;
  deltaBpm: number | null;
  sector: 1 | 2 | 3;
  predatorState: PredatorState;
  predatorDist: number;
  active: boolean;
}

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
}

interface AudioGraph {
  context: AudioContextLike;
  master: GainNodeLike;
  bed: GainNodeLike;
  filter: FilterNodeLike;
  oscillator: OscillatorLike;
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

function createGraph(context: AudioContextLike, active: boolean): AudioGraph {
  const at = context.currentTime;
  const master = context.createGain();
  const bed = context.createGain();
  const filter = makeFilter(context, { type: 'lowpass', hz: 140 }, at);
  const oscillator = context.createOscillator();
  master.gain.setValueAtTime(0, at);
  bed.gain.setValueAtTime(active ? BED_GAIN : 0, at);
  master.connect(context.destination);
  bed.connect(master);
  filter.connect(bed);
  oscillator.type = 'triangle';
  oscillator.frequency.setValueAtTime(54, at);
  oscillator.connect(filter);
  oscillator.start(at);
  return { context, master, bed, filter, oscillator };
}

export class HydrophoneAudio {
  private muted = true;
  private active = false;
  private audible = false;
  private disposed = false;
  private graph: AudioGraph | null = null;
  private readonly voices = new Set<Voice>();
  private lastBeat = -Infinity;
  private lastClick = -Infinity;
  private lastGroan = -Infinity;

  constructor(private readonly factory: () => AudioContextLike = () => new AudioContext()) {}

  isMuted(): boolean { return this.muted; }

  setMuted(muted: boolean): void {
    if (this.disposed) return;
    if (!muted && this.graph === null) {
      let context: AudioContextLike | undefined;
      try {
        context = this.factory();
        this.graph = createGraph(context, this.active);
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

  update({ nowMs, pulseBpm, deltaBpm, sector, predatorState, predatorDist, active }: HydrophoneUpdate): void {
    if (this.disposed) return;
    this.active = active;
    this.syncGain();
    const graph = this.runningGraph();
    if (!this.audible || !graph || !Number.isFinite(nowMs)) return;
    const at = graph.context.currentTime;

    if (pulseBpm === null || !Number.isFinite(pulseBpm)) this.lastBeat = -Infinity;
    else if (nowMs - this.lastBeat >= 60_000 / Math.max(40, Math.min(160, pulseBpm))) {
      const intensity = (deltaBpm ?? 0) > 8 ? 1.35 : 1;
      this.play(graph, at, { from: 62, to: 38, seconds: 0.14, peak: 0.038 * intensity });
      this.play(graph, at, { from: 52, to: 34, seconds: 0.12, peak: 0.023 * intensity, delay: 0.155 });
      this.lastBeat = nowMs;
    }

    const click = CLICK_MODES[predatorState];
    if (Number.isFinite(predatorDist) && predatorDist < click.range) {
      const distance = Math.max(0, Math.min(1, predatorDist / click.scale));
      if (nowMs - this.lastClick >= click.minMs + distance * (click.maxMs - click.minMs)) {
        const hz = 2350 - distance * 430;
        const peak = predatorState === 'RETREAT' ? click.peak * (1 - distance * 0.75) : click.peak;
        this.play(graph, at, {
          from: hz, to: Math.max(1850, hz - 180), seconds: 0.022, peak, attack: 0.002,
          filter: { type: 'bandpass', hz, q: 2.2 },
        });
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
  }

  triggerPing(): void {
    const graph = this.runningGraph();
    if (!this.audible || !graph) return;
    const at = graph.context.currentTime;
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
    stop(graph.oscillator);
    for (const node of [graph.oscillator, graph.filter, graph.bed, graph.master]) node.disconnect();
    if (graph.context.state !== 'closed') void graph.context.close().catch(() => {});
  }

  private runningGraph() {
    return !this.muted && this.graph?.context.state === 'running' ? this.graph : null;
  }

  private syncGain(force = false) {
    const audible = this.active && !this.muted;
    if (!this.graph || (!force && audible === this.audible)) return;
    this.audible = audible;
    const { context, master, bed } = this.graph;
    const now = context.currentTime;
    hold(master.gain, now);
    master.gain.setTargetAtTime(audible ? 1 : 0, now, RAMP);
    hold(bed.gain, now);
    bed.gain.setTargetAtTime(audible ? BED_GAIN : 0, now, RAMP);
    if (audible) return;
    this.lastBeat = this.lastClick = this.lastGroan = -Infinity;
    for (const voice of this.voices) {
      hold(voice.gain.gain, now);
      voice.gain.gain.setTargetAtTime(FLOOR, now, RAMP);
      voice.end = Math.min(voice.end, voice.start > now ? now : now + RAMP * 5);
      stop(voice.oscillator, voice.end);
      if (voice.start > now) this.release(voice);
    }
  }

  private play({ context, master }: AudioGraph, at: number, tone: Tone) {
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
    gain.connect(master);
    const voice = { oscillator, gain, filter, start, end };
    this.voices.add(voice);
    oscillator.onended = () => this.release(voice);
    oscillator.start(start);
    oscillator.stop(end);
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
