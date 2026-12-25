import type { DiveState } from '../engine/stealthEngine';
import { AUDIO_PATHS, MAX_AUDIO_ASSET_BYTES, MUSIC_STEMS, SFX_MANIFEST, VOICE_LINES } from '../shared/audioCatalog';
import type { AudioContextLike } from './starterAudio';

export { MUSIC_STEMS, SFX_MANIFEST, VOICE_LINES };
export type VoiceId = keyof typeof VOICE_LINES;
type SfxId = keyof typeof SFX_MANIFEST;
type StemId = keyof typeof MUSIC_STEMS;

declare const __HULLBEAT_AUDIO_PATHS__: string[] | undefined;
const shipped = new Set(typeof __HULLBEAT_AUDIO_PATHS__ === 'undefined' ? [] : __HULLBEAT_AUDIO_PATHS__);
const SQUELCH_SECONDS = 0.035;
const COOLDOWN_MS = 7000;
const RADIO_GAP_MS = 200;
const EXPIRES_MS = 4500;
const PRIORITY: Record<VoiceId, number> = {
  dive_start: 3, sector_1: 1, sector_2: 2, sector_3: 2, gate_approach: 2, gate_unlocked: 3, gate_alarm: 5,
  bio_lock_eyes: 3, bio_lock_voice: 3, bio_lock_steady: 3, bio_lock_pulse: 3,
  dont_look_warn: 6, dont_look_clear: 4, sensor_degraded: 4,
  silent_ballast: 2, dead_silent: 3, deep_echo: 3, voice_cache: 3, torpedo_away: 1, flare_out: 1,
  predator_hunt: 4, hull_hit: 5, oxygen_low: 5, extracted: 6, hull_breach: 6,
};
const RADIO_CURVE = Float32Array.from({ length: 256 }, (_, i) => Math.tanh(1.7 * (2 * i / 255 - 1)) / Math.tanh(1.7));

type AssetKind = 'voice' | 'sfx' | 'music';
type Destination = AudioContextLike['destination'];
export interface SampleHandle { durationMs: number; stop(): void }
export interface RadioCue { id: VoiceId; durationMs: number }

interface AssetOptions {
  context?: AudioContext;
  sfxDestination?: Destination;
  voiceDestination?: Destination;
  load?: (asset: string) => Promise<ArrayBuffer | null>;
}

function connect(node: Destination, destination: Destination): void {
  node.connect(destination);
}

async function readBundledAudio(asset: string): Promise<ArrayBuffer | null> {
  if (!shipped.has(asset) || typeof window === 'undefined') return null;
  if (window.hullbeat?.readAudioAsset) return window.hullbeat.readAudioAsset(asset);
  if (typeof fetch !== 'function' || !['http:', 'https:'].includes(window.location.protocol)) return null;
  const url = new URL(`audio/${asset}`, window.location.href);
  const response = await fetch(url, { mode: 'same-origin', credentials: 'same-origin', redirect: 'error' });
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_AUDIO_ASSET_BYTES) return null;
  return response.arrayBuffer();
}

export class AudioAssetBank {
  private readonly files = new Map<string, AudioBuffer | null>();
  private readonly samples = new Map<SampleHandle, AssetKind>();
  private readonly spoken = new Map<VoiceId, number>();
  private pending: { id: VoiceId; at: number }[] = [];
  private activeUntil = -Infinity;
  private voiceStop: (() => void) | undefined;
  private preloadTask?: Promise<void>;
  private voiceEnabled = true;
  private sfxEnabled = true;
  private disposed = false;

  constructor(private readonly options: AssetOptions = {}) {}

  preload(): Promise<void> {
    this.preloadTask ??= this.loadFiles();
    return this.preloadTask;
  }

  private async loadFiles(): Promise<void> {
    const { context, load = readBundledAudio } = this.options;
    if (!context || this.disposed) return;
    await Promise.all(AUDIO_PATHS.map(async (asset) => {
      let buffer: AudioBuffer | null = null;
      try {
        const bytes = await load(asset);
        if (bytes?.byteLength && bytes.byteLength <= MAX_AUDIO_ASSET_BYTES && !this.disposed) {
          buffer = await context.decodeAudioData(bytes);
        }
      } catch {
        buffer = null;
      }
      if (!this.disposed) this.files.set(asset, buffer);
    }));
  }

  setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
    if (!enabled) this.cancelRadio();
  }

  setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    if (!enabled) this.stopEffects();
  }

  stopEffects(): void {
    for (const [sample, kind] of this.samples) if (kind === 'sfx') sample.stop();
  }

  canSpeak(id: VoiceId, nowMs: number): boolean {
    return this.voiceEnabled && !this.disposed && Number.isFinite(nowMs) && nowMs >= this.activeUntil
      && nowMs - (this.spoken.get(id) ?? -Infinity) >= COOLDOWN_MS;
  }

  markSpoken(id: VoiceId, nowMs: number, durationMs: number): void {
    this.spoken.set(id, nowMs);
    this.activeUntil = nowMs + durationMs + RADIO_GAP_MS;
  }

  playVoice(id: VoiceId, nowMs: number): void {
    if (!this.voiceEnabled || this.disposed || !Number.isFinite(nowMs)
      || nowMs - (this.spoken.get(id) ?? -Infinity) < COOLDOWN_MS) return;
    this.pending = this.pending.filter((item) => item.id !== id && nowMs - item.at <= EXPIRES_MS);
    this.pending.push({ id, at: nowMs });
    this.pending.sort((a, b) => PRIORITY[b.id] - PRIORITY[a.id] || a.at - b.at);
    this.pending.length = Math.min(4, this.pending.length);
  }

  tickVoice(nowMs: number, fallback: (id: VoiceId) => number | SampleHandle): RadioCue | null {
    this.pending = this.pending.filter((item) => nowMs - item.at <= EXPIRES_MS);
    const cue = this.pending[0];
    if (!cue || !this.canSpeak(cue.id, nowMs)) return null;
    this.pending.shift();
    this.voiceStop?.();
    const playback = this.startRadioSample(cue.id) ?? fallback(cue.id);
    const durationMs = typeof playback === 'number' ? playback : playback.durationMs;
    this.voiceStop = typeof playback === 'number' ? undefined : () => playback.stop();
    this.markSpoken(cue.id, nowMs, durationMs);
    return { id: cue.id, durationMs };
  }

  cancelRadio(resetCooldown = false): void {
    this.pending = [];
    this.activeUntil = -Infinity;
    this.voiceStop?.();
    this.voiceStop = undefined;
    if (resetCooldown) this.spoken.clear();
  }

  playSfx(id: SfxId, level = 0.35): boolean {
    return this.sfxEnabled && this.startSample('sfx', id, this.options.sfxDestination, level) !== null;
  }

  playStem(id: StemId, destination: Destination, offsetSeconds: number): SampleHandle | null {
    return this.startSample('music', id, destination, 1, offsetSeconds);
  }

  private startRadioSample(id: VoiceId): SampleHandle | null {
    const { context, voiceDestination } = this.options;
    if (!this.files.get(`voice/${id}.mp3`) || !context || !voiceDestination) return null;
    const high = context.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 340;
    const low = context.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 3200;
    const shaper = context.createWaveShaper();
    shaper.curve = RADIO_CURVE;
    high.connect(low);
    low.connect(shaper);
    connect(shaper, voiceDestination);
    const click = context.createOscillator();
    const gain = context.createGain();
    const nodes = [high, low, shaper, click, gain];
    const voice = this.startSample('voice', id, high, 0.62, 0, SQUELCH_SECONDS, () => {
      click.onended = null;
      try { click.stop(); } catch { /* It may have already stopped. */ }
      nodes.forEach((node) => node.disconnect());
    });
    if (!voice) {
      nodes.forEach((node) => node.disconnect());
      return null;
    }
    const at = context.currentTime;
    click.type = 'square';
    click.frequency.value = 1150;
    gain.gain.setValueAtTime(0.022, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + SQUELCH_SECONDS);
    click.connect(gain);
    gain.connect(high);
    click.start(at);
    click.stop(at + SQUELCH_SECONDS);
    return voice;
  }

  private startSample(kind: AssetKind, id: string, destination: Destination | undefined, level: number, offset = 0,
    delay = 0, cleanup?: () => void): SampleHandle | null {
    const { context } = this.options;
    const buffer = this.files.get(`${kind}/${id}.mp3`);
    if (this.disposed || context?.state !== 'running' || !destination || !buffer || this.samples.size >= 24
      || !Number.isFinite(buffer.duration) || buffer.duration <= 0) return null;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.loop = kind === 'music';
    gain.gain.value = level;
    source.connect(gain);
    connect(gain, destination);
    const release = () => {
      if (!this.samples.delete(handle)) return;
      source.onended = null;
      source.disconnect();
      gain.disconnect();
      cleanup?.();
    };
    const handle: SampleHandle = { durationMs: Math.ceil((buffer.duration + delay) * 1000),
      stop: () => {
        if (!this.samples.has(handle)) return;
        try { source.stop(); } finally { release(); }
      } };
    this.samples.set(handle, kind);
    source.onended = release;
    try {
      const from = context.currentTime + delay;
      if (source.loop) source.start(from, offset % buffer.duration);
      else source.start(from);
      return handle;
    } catch {
      release();
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelRadio();
    for (const sample of this.samples.keys()) sample.stop();
    this.files.clear();
  }
}

export function diveCallouts(previous: DiveState, next: DiveState, active: boolean, saidIntro: boolean): VoiceId[] {
  if (!previous.outcome && next.outcome === 'EXTRACTED') return ['extracted'];
  if (!previous.outcome && next.outcome === 'HULL_BREACH') return ['hull_breach'];
  if (!active) return [];

  const calls: VoiceId[] = [];
  const approaching = (dive: DiveState) => dive.listeningGates.find((gate) => !gate.unlocked
    && gate.x >= dive.player.x && gate.x - dive.player.x <= 145)?.id;
  if (!saidIntro) calls.push('dive_start');
  if (!saidIntro || previous.sector !== next.sector) calls.push(`sector_${next.sector}`);
  if (approaching(next) && approaching(next) !== approaching(previous)) calls.push('gate_approach');
  if (next.gateAlarmUntilMs > previous.gateAlarmUntilMs) calls.push('gate_alarm');
  else if (next.lastGateUnlockMs > previous.lastGateUnlockMs) calls.push('gate_unlocked');
  if (next.silentBallastActive && !previous.silentBallastActive) calls.push('silent_ballast');
  if (next.deadSilentActive && !previous.deadSilentActive) calls.push('dead_silent');
  if (next.deepEchoPings > previous.deepEchoPings) calls.push('deep_echo');
  if (next.lastCacheUnlockMs > previous.lastCacheUnlockMs) calls.push('voice_cache');
  if (next.lastTorpedoMs > previous.lastTorpedoMs) calls.push('torpedo_away');
  if (next.lastFlareMs > previous.lastFlareMs) calls.push('flare_out');
  if (next.predator.state === 'HUNT' && previous.predator.state !== 'HUNT') calls.push('predator_hunt');
  if (next.hull < previous.hull) calls.push('hull_hit');
  if (next.oxygen <= 25 && previous.oxygen > 25) calls.push('oxygen_low');
  if (next.dontLook.phase === 'WARN' && previous.dontLook.phase !== 'WARN') calls.push('dont_look_warn');
  if (next.dontLook.phase === 'CLEAR' && previous.dontLook.phase !== 'CLEAR') calls.push('dont_look_clear');
  if (next.status === 'SENSOR_STALE' && previous.status !== 'SENSOR_STALE') calls.push('sensor_degraded');
  const activeStep = (dive: DiveState) => {
    const gate = dive.listeningGates.find((g) => !g.unlocked && g.engaged);
    if (!gate?.bioLock) return null;
    const sig = gate.bioLock.steps[gate.bioLock.index];
    return sig ? `${gate.id}:${sig}` : null;
  };
  const nextStep = activeStep(next);
  if (nextStep && nextStep !== activeStep(previous)) {
    const sig = nextStep.split(':')[1];
    if (sig === 'EYES') calls.push('bio_lock_eyes');
    else if (sig === 'VOICE') calls.push('bio_lock_voice');
    else if (sig === 'BREATH') calls.push('bio_lock_steady');
    else if (sig === 'PULSE') calls.push('bio_lock_pulse');
  }
  return calls;
}
