import type { LevelId } from '../engine/campaign';

export const AUDIO_SETTINGS_KEY = 'hullbeat.audio.v1';
export const REVERB_SECONDS = 3.5;
export const SILENCE_SCARE_MS = 700;
export const LIMITER_PEAK_CEILING = 0.891; // -1.0 dBFS

export interface AudioSettings {
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  voiceVolume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: Readonly<AudioSettings> = Object.freeze({
  masterVolume: 0.88,
  musicVolume: 0.85,
  sfxVolume: 0.9,
  voiceVolume: 0.95,
  muted: false,
});

export interface LevelMusicalPalette {
  readonly name: string;
  readonly baseBpm: number;
  readonly padHz: readonly [number, number, number];
  readonly scaleHz: readonly number[];
}

// One to two octaves above sub-bass so harmonics survive laptop speakers (>200 Hz).
export const LEVEL_PALETTES: Readonly<Record<LevelId, LevelMusicalPalette>> = {
  1: {
    name: 'D Dorian',
    baseBpm: 84,
    padHz: [293.66, 440.0, 587.33], // D4, A4, D5
    scaleHz: [293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25],
  },
  2: {
    name: 'C Phrygian',
    baseBpm: 92,
    padHz: [261.63, 311.13, 392.0], // C4, Eb4, G4
    scaleHz: [261.63, 277.18, 311.13, 349.23, 392.0, 415.3, 466.16],
  },
  3: {
    name: 'E Locrian',
    baseBpm: 104,
    padHz: [329.63, 466.16, 659.25], // E4, Bb4, E5
    scaleHz: [329.63, 349.23, 392.0, 440.0, 466.16, 523.25, 587.33],
  },
};

export function clampVolume(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

export function loadAudioSettings(): AudioSettings {
  try {
    const raw = window.localStorage.getItem(AUDIO_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    return {
      masterVolume: clampVolume(parsed.masterVolume, DEFAULT_AUDIO_SETTINGS.masterVolume),
      musicVolume: clampVolume(parsed.musicVolume, DEFAULT_AUDIO_SETTINGS.musicVolume),
      sfxVolume: clampVolume(parsed.sfxVolume, DEFAULT_AUDIO_SETTINGS.sfxVolume),
      voiceVolume: clampVolume(parsed.voiceVolume, DEFAULT_AUDIO_SETTINGS.voiceVolume),
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_AUDIO_SETTINGS.muted,
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function saveAudioSettings(settings: AudioSettings): void {
  try {
    window.localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify({
      masterVolume: clampVolume(settings.masterVolume, DEFAULT_AUDIO_SETTINGS.masterVolume),
      musicVolume: clampVolume(settings.musicVolume, DEFAULT_AUDIO_SETTINGS.musicVolume),
      sfxVolume: clampVolume(settings.sfxVolume, DEFAULT_AUDIO_SETTINGS.sfxVolume),
      voiceVolume: clampVolume(settings.voiceVolume, DEFAULT_AUDIO_SETTINGS.voiceVolume),
      muted: Boolean(settings.muted),
    }));
  } catch {
    // ignore storage errors
  }
}

export function heartbeatToTempoBpm(pulseBpm: number | null | undefined, fallbackBpm = 88): number {
  if (typeof pulseBpm !== 'number' || !Number.isFinite(pulseBpm) || pulseBpm <= 0) {
    return Math.max(60, Math.min(140, fallbackBpm));
  }
  return Math.max(60, Math.min(140, pulseBpm));
}

export function createAbyssalReverbImpulseData(sampleRate: number, seconds = REVERB_SECONDS): [Float32Array, Float32Array] {
  const length = Math.max(1, Math.round(sampleRate * seconds));
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  let seedL = 0x13579bdf;
  let seedR = 0x2468ace1;
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < length; i += 1) {
    seedL = (Math.imul(seedL, 1664525) + 1013904223) >>> 0;
    seedR = (Math.imul(seedR, 1664525) + 1013904223) >>> 0;
    const whiteL = (seedL / 2 ** 32) * 2 - 1;
    const whiteR = (seedR / 2 ** 32) * 2 - 1;
    const decay = Math.exp((-4.6 * i) / length);
    lpL = lpL * 0.72 + whiteL * 0.28;
    lpR = lpR * 0.72 + whiteR * 0.28;
    left[i] = lpL * decay;
    right[i] = lpR * decay;
  }
  return [left, right];
}

export function createPinkNoiseData(sampleRate: number, seconds = 2.0): Float32Array {
  const length = Math.max(1, Math.round(sampleRate * seconds));
  const out = new Float32Array(length);
  let seed = 0x9e3779b9;
  let b0 = 0; let b1 = 0; let b2 = 0;
  for (let i = 0; i < length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = (seed / 2 ** 32) * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    out[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * 0.18));
  }
  return out;
}

export interface MasterMixChain {
  readonly musicBus: GainNode;
  readonly sfxBus: GainNode;
  readonly voiceBus: GainNode;
  readonly reverbSend: GainNode;
  readonly masterGain: GainNode;
  readonly predatorPanner: PannerNode;
  readonly waterSource: AudioBufferSourceNode;
  readonly waterGain: GainNode;
  readonly noiseBuffer: AudioBuffer;
  setPredatorPosition(dx: number, dz: number, dy: number): void;
  dispose(): void;
}

export function createMasterMix(context: BaseAudioContext, settings: AudioSettings = DEFAULT_AUDIO_SETTINGS): MasterMixChain {
  const at = context.currentTime;
  const musicBus = context.createGain();
  const sfxBus = context.createGain();
  const voiceBus = context.createGain();
  const reverbSend = context.createGain();
  const reverbReturn = context.createGain();
  const compressor = context.createDynamicsCompressor();
  const limiter = context.createDynamicsCompressor();
  const masterGain = context.createGain();

  musicBus.gain.setValueAtTime(settings.musicVolume, at);
  sfxBus.gain.setValueAtTime(settings.sfxVolume, at);
  voiceBus.gain.setValueAtTime(settings.voiceVolume, at);
  reverbSend.gain.setValueAtTime(0.32, at);
  reverbReturn.gain.setValueAtTime(0.38, at);

  compressor.threshold.setValueAtTime(-16, at);
  compressor.knee.setValueAtTime(12, at);
  compressor.ratio.setValueAtTime(3, at);
  compressor.attack.setValueAtTime(0.008, at);
  compressor.release.setValueAtTime(0.16, at);

  // Brickwall limiter keeping output <= -1 dBFS without clipping.
  limiter.threshold.setValueAtTime(-1.2, at);
  limiter.knee.setValueAtTime(0, at);
  limiter.ratio.setValueAtTime(20, at);
  limiter.attack.setValueAtTime(0.001, at);
  limiter.release.setValueAtTime(0.05, at);

  masterGain.gain.setValueAtTime(Math.min(LIMITER_PEAK_CEILING, settings.masterVolume), at);

  // 3.5 s generated abyssal convolution reverb.
  const [irL, irR] = createAbyssalReverbImpulseData(context.sampleRate, REVERB_SECONDS);
  const irBuf = context.createBuffer(2, irL.length, context.sampleRate);
  irBuf.copyToChannel(irL as Float32Array<ArrayBuffer>, 0);
  irBuf.copyToChannel(irR as Float32Array<ArrayBuffer>, 1);
  const convolver = context.createConvolver();
  convolver.buffer = irBuf;

  // Noise-based ocean water bed (>200 Hz presence for laptop speakers).
  const noiseSamples = createPinkNoiseData(context.sampleRate, 2.0);
  const noiseBuffer = context.createBuffer(1, noiseSamples.length, context.sampleRate);
  noiseBuffer.copyToChannel(noiseSamples as Float32Array<ArrayBuffer>, 0);
  const waterSource = context.createBufferSource();
  waterSource.buffer = noiseBuffer;
  waterSource.loop = true;
  const waterFilter = context.createBiquadFilter();
  waterFilter.type = 'bandpass';
  waterFilter.frequency.setValueAtTime(380, at);
  waterFilter.Q.setValueAtTime(0.85, at);
  const waterGain = context.createGain();
  waterGain.gain.setValueAtTime(0.08, at);
  waterSource.connect(waterFilter);
  waterFilter.connect(waterGain);
  waterGain.connect(sfxBus);
  waterSource.start(at);

  // HRTF 3D panner for Leviathan sounds.
  const predatorPanner = context.createPanner();
  predatorPanner.panningModel = 'HRTF';
  predatorPanner.distanceModel = 'inverse';
  predatorPanner.refDistance = 35;
  predatorPanner.maxDistance = 600;
  predatorPanner.rolloffFactor = 0.85;
  predatorPanner.connect(sfxBus);
  predatorPanner.connect(reverbSend);

  musicBus.connect(compressor);
  musicBus.connect(reverbSend);
  sfxBus.connect(compressor);
  sfxBus.connect(reverbSend);
  voiceBus.connect(compressor);
  reverbSend.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(compressor);
  compressor.connect(limiter);
  limiter.connect(masterGain);
  masterGain.connect(context.destination);

  return {
    musicBus,
    sfxBus,
    voiceBus,
    reverbSend,
    masterGain,
    predatorPanner,
    waterSource,
    waterGain,
    noiseBuffer,
    setPredatorPosition(dx: number, dz: number, dy: number) {
      const t = context.currentTime;
      const sx = Number.isFinite(dy) ? dy / 14 : 0; // lateral left/right
      const sy = Number.isFinite(dz) ? dz / 14 : 0; // vertical depth
      const sz = Number.isFinite(dx) ? -dx / 14 : -10; // forward/back
      if (predatorPanner.positionX) {
        predatorPanner.positionX.setTargetAtTime(sx, t, 0.04);
        predatorPanner.positionY.setTargetAtTime(sy, t, 0.04);
        predatorPanner.positionZ.setTargetAtTime(sz, t, 0.04);
      } else if (typeof predatorPanner.setPosition === 'function') {
        predatorPanner.setPosition(sx, sy, sz);
      }
    },
    dispose() {
      try { waterSource.stop(); } catch { /* already stopped */ }
      waterSource.disconnect();
      waterFilter.disconnect();
      waterGain.disconnect();
      predatorPanner.disconnect();
      reverbSend.disconnect();
      convolver.disconnect();
      reverbReturn.disconnect();
      musicBus.disconnect();
      sfxBus.disconnect();
      voiceBus.disconnect();
      compressor.disconnect();
      limiter.disconnect();
      masterGain.disconnect();
    },
  };
}

/** First-order 200 Hz high-pass RMS & peak dBFS measurement for AC-29 verification. */
export function measureBandMetrics(samples: Float32Array, sampleRate: number, highPassHz = 200): {
  rmsDbfsAboveCutoff: number;
  peakDbfs: number;
  clippedSamples: number;
} {
  const rc = 1 / (2 * Math.PI * highPassHz);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);
  let prevX = 0;
  let prevY = 0;
  let sumSq = 0;
  let peak = 0;
  let clippedSamples = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i]!;
    const abs = Math.abs(x);
    if (abs > peak) peak = abs;
    if (abs > 0.999) clippedSamples += 1;
    const y = alpha * (prevY + x - prevX);
    prevX = x;
    prevY = y;
    sumSq += y * y;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
  return {
    rmsDbfsAboveCutoff: rms > 1e-9 ? 20 * Math.log10(rms) : -180,
    peakDbfs: peak > 1e-9 ? 20 * Math.log10(peak) : -180,
    clippedSamples,
  };
}
