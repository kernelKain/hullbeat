interface AudioParamLike {
  setValueAtTime(value: number, at: number): unknown;
  setTargetAtTime(value: number, at: number, timeConstant: number): unknown;
  exponentialRampToValueAtTime(value: number, at: number): unknown;
  cancelScheduledValues(at: number): unknown;
}

interface NodeLike {
  connect(destination: NodeLike): unknown;
  disconnect(): void;
}
interface GainLike extends NodeLike { gain: AudioParamLike }
interface FilterLike extends NodeLike { type: BiquadFilterType; frequency: AudioParamLike }
interface OscillatorLike extends NodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  start(at?: number): void;
  stop(at?: number): void;
  onended: ((event: Event) => void) | null;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: AudioContextState;
  readonly destination: NodeLike;
  createGain(): GainLike;
  createBiquadFilter(): FilterLike;
  createOscillator(): OscillatorLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

interface AudioUpdate {
  nowMs: number;
  pulseBpm: number | null;
  deltaBpm: number | null;
  active: boolean;
}

const RAMP_SECONDS = 0.04;
const SILENT_GAIN = 0.0001;

interface Voice {
  oscillator: OscillatorLike;
  gain: GainLike;
  end: number;
}

export class StarterAudio {
  private muted = true;
  private active = false;
  private audible = false;
  private disposed = false;
  private context: AudioContextLike | null = null;
  private master: GainLike | null = null;
  private ambient: { oscillator: OscillatorLike; filter: FilterLike; gain: GainLike } | null = null;
  private nextBeatMs: number | null = null;
  private readonly voices = new Set<Voice>();

  constructor(private readonly factory: () => AudioContextLike = () => new AudioContext()) {}

  isMuted(): boolean { return this.muted; }

  setMuted(muted: boolean): void {
    if (this.disposed) return;
    if (!muted && !this.context) {
      try { this.initialize(this.factory()); }
      catch { return; }
    }
    this.muted = muted;
    if (!muted && this.context?.state === 'suspended') void this.context.resume().catch(() => {});
    this.syncGain();
  }

  update({ nowMs, pulseBpm, deltaBpm, active }: AudioUpdate): void {
    if (this.disposed) return;
    this.active = active;
    this.syncGain();
    const audio = this.context;
    if (!this.audible || audio?.state !== 'running' || pulseBpm === null || !Number.isFinite(pulseBpm)) {
      this.nextBeatMs = null;
      return;
    }
    if (!Number.isFinite(nowMs) || (this.nextBeatMs !== null && nowMs < this.nextBeatMs)) return;
    const at = audio.currentTime;
    const intensity = deltaBpm !== null && deltaBpm > 8 ? 1.35 : 1;
    this.tone(62, 38, at, 0.14, 0.038 * intensity);
    this.tone(52, 34, at + 0.155, 0.12, 0.023 * intensity);
    this.nextBeatMs = nowMs + 60_000 / Math.max(40, Math.min(160, pulseBpm));
  }

  triggerPing(): void {
    if (!this.audible || this.context?.state !== 'running') return;
    const at = this.context.currentTime;
    this.tone(760, 490, at, 0.29, 0.055);
    this.tone(1520, 980, at, 0.22, 0.011);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.muted = true;
    this.audible = false;
    for (const voice of this.voices) {
      this.stop(voice.oscillator);
      this.release(voice);
    }
    if (this.ambient) {
      const { oscillator, filter, gain } = this.ambient;
      this.stop(oscillator);
      oscillator.disconnect();
      filter.disconnect();
      gain.disconnect();
    }
    this.master?.disconnect();
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.ambient = null;
    this.master = null;
    this.context = null;
  }

  private initialize(audio: AudioContextLike) {
    this.context = audio;
    const at = audio.currentTime;
    const master = audio.createGain();
    const gain = audio.createGain();
    const filter = audio.createBiquadFilter();
    const oscillator = audio.createOscillator();
    master.gain.setValueAtTime(0, at);
    master.connect(audio.destination);
    gain.gain.setValueAtTime(0.025, at);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(140, at);
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(54, at);
    oscillator.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    oscillator.start(at);
    this.master = master;
    this.ambient = { oscillator, filter, gain };
  }

  private syncGain() {
    const audible = this.active && !this.muted && this.context !== null;
    if (audible === this.audible || !this.context || !this.master) return;
    this.audible = audible;
    const now = this.context.currentTime;
    this.master.gain.setTargetAtTime(audible ? 1 : 0, now, RAMP_SECONDS);
    if (!audible) {
      this.nextBeatMs = null;
      for (const voice of this.voices) {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setTargetAtTime(SILENT_GAIN, now, RAMP_SECONDS);
        this.stop(voice.oscillator, Math.min(voice.end, now + 0.16));
      }
    }
  }

  private tone(startHz: number, endHz: number, at: number, duration: number, peak: number) {
    if (!this.context || !this.master) return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const end = at + duration;
    oscillator.frequency.setValueAtTime(startHz, at);
    oscillator.frequency.exponentialRampToValueAtTime(endHz, at + duration * 0.72);
    if (at > this.context.currentTime) gain.gain.setValueAtTime(SILENT_GAIN, this.context.currentTime);
    gain.gain.setValueAtTime(SILENT_GAIN, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(SILENT_GAIN, end);
    const voice = { oscillator, gain, end };
    this.voices.add(voice);
    oscillator.connect(gain);
    gain.connect(this.master);
    oscillator.onended = () => this.release(voice);
    oscillator.start(at);
    oscillator.stop(end);
  }

  private stop(oscillator: OscillatorLike, at?: number) {
    try { oscillator.stop(at); } catch { /* The source can already have ended. */ }
  }

  private release(voice: Voice) {
    const { oscillator, gain } = voice;
    oscillator.onended = null;
    oscillator.disconnect();
    gain.disconnect();
    this.voices.delete(voice);
  }
}
