import { AudioAssetBank, type SampleHandle } from './audioAssets';
import { createAbyssalReverbImpulseData, createPinkNoiseData, LIMITER_PEAK_CEILING, loadAudioSettings } from './audioMix';

const MENU_CHORD_HZ = [293.66, 349.23, 440.0, 523.25]; // D minor 9 underwater shimmer (>200 Hz)
export type MenuTheme = 'menu' | 'debrief';

/**
 * Plays atmospheric menu / calibration / debrief music starting on the first user gesture,
 * preferring bundled local studio MP3 themes with automatic procedural Web Audio fallback.
 */
export class MenuAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private proceduralBus: GainNode | null = null;
  private studioBus: GainNode | null = null;
  private assets: AudioAssetBank | null = null;
  private activeStem: SampleHandle | null = null;
  private activeStemId: 'menu_theme' | 'extraction_theme' | null = null;
  private oscs: OscillatorNode[] = [];
  private noiseSource: AudioBufferSourceNode | null = null;
  private running = false;
  private enabled = true;
  private theme: MenuTheme = 'menu';

  setTheme(theme: MenuTheme): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (this.running && this.enabled) this.syncStudioStem();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!this.context || !this.master) return;
    const settings = loadAudioSettings();
    const target = enabled && !settings.muted ? Math.min(LIMITER_PEAK_CEILING, settings.masterVolume * settings.musicVolume * 0.32) : 0;
    this.master.gain.setTargetAtTime(target, this.context.currentTime, 0.18);
    if (enabled) this.syncStudioStem();
    else {
      this.activeStem?.stop();
      this.activeStem = null;
      this.activeStemId = null;
    }
  }

  private syncStudioStem(): void {
    if (!this.context || !this.assets || !this.studioBus || !this.proceduralBus || !this.enabled) return;
    const desired = this.theme === 'debrief' ? 'extraction_theme' : 'menu_theme';
    if (this.activeStemId === desired && this.activeStem) return;
    this.activeStem?.stop();
    this.activeStem = null;
    this.activeStemId = null;
    const handle = this.assets.playStem(desired, this.studioBus, 0);
    const at = this.context.currentTime;
    if (handle) {
      this.activeStem = handle;
      this.activeStemId = desired;
      this.studioBus.gain.setTargetAtTime(1, at, 0.25);
      this.proceduralBus.gain.setTargetAtTime(0, at, 0.25);
    } else {
      this.studioBus.gain.setTargetAtTime(0, at, 0.2);
      this.proceduralBus.gain.setTargetAtTime(1, at, 0.2);
    }
  }

  unlockFromGesture(): void {
    if (this.running || !this.enabled) return;
    const settings = loadAudioSettings();
    if (settings.muted) return;
    try {
      const ctx = this.context ?? new AudioContext();
      this.context = ctx;
      if (ctx.state === 'suspended') void ctx.resume().then(() => this.syncStudioStem()).catch(() => {});
      if (this.oscs.length > 0) {
        this.running = true;
        this.setEnabled(this.enabled);
        return;
      }
      const at = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, at);
      const proceduralBus = ctx.createGain();
      proceduralBus.gain.setValueAtTime(1, at);
      const studioBus = ctx.createGain();
      studioBus.gain.setValueAtTime(0, at);
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.setValueAtTime(-1.5, at);
      limiter.ratio.setValueAtTime(20, at);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1150, at);

      const [irL, irR] = createAbyssalReverbImpulseData(ctx.sampleRate, 3.5);
      const irBuf = ctx.createBuffer(2, irL.length, ctx.sampleRate);
      irBuf.copyToChannel(irL as Float32Array<ArrayBuffer>, 0);
      irBuf.copyToChannel(irR as Float32Array<ArrayBuffer>, 1);
      const convolver = ctx.createConvolver();
      convolver.buffer = irBuf;
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.45, at);

      filter.connect(proceduralBus);
      filter.connect(convolver);
      convolver.connect(wet);
      wet.connect(proceduralBus);
      proceduralBus.connect(master);
      studioBus.connect(master);
      master.connect(limiter);
      limiter.connect(ctx.destination);

      this.oscs = MENU_CHORD_HZ.map((hz, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = i % 2 === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(hz, at);
        g.gain.setValueAtTime(i === 0 ? 0.14 : 0.08, at);
        osc.connect(g);
        g.connect(filter);
        osc.start(at);
        return osc;
      });

      const pink = createPinkNoiseData(ctx.sampleRate, 2.0);
      const nBuf = ctx.createBuffer(1, pink.length, ctx.sampleRate);
      nBuf.copyToChannel(pink as Float32Array<ArrayBuffer>, 0);
      const nSrc = ctx.createBufferSource();
      nSrc.buffer = nBuf;
      nSrc.loop = true;
      const nFilt = ctx.createBiquadFilter();
      nFilt.type = 'bandpass';
      nFilt.frequency.setValueAtTime(340, at);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.06, at);
      nSrc.connect(nFilt);
      nFilt.connect(nGain);
      nGain.connect(proceduralBus);
      nSrc.start(at);

      this.noiseSource = nSrc;
      this.master = master;
      this.proceduralBus = proceduralBus;
      this.studioBus = studioBus;
      const assets = new AudioAssetBank({ context: ctx });
      this.assets = assets;
      void assets.preload().then(() => {
        if (this.running && this.enabled) this.syncStudioStem();
      });

      this.running = true;
      this.setEnabled(this.enabled);
    } catch {
      // AudioContext unavailable in headless/restricted environment
    }
  }

  dispose(): void {
    this.running = false;
    this.activeStem?.stop();
    this.activeStem = null;
    this.activeStemId = null;
    this.assets?.dispose();
    this.assets = null;
    for (const osc of this.oscs) {
      try { osc.stop(); } catch { /* noop */ }
      osc.disconnect();
    }
    this.oscs = [];
    if (this.noiseSource) {
      try { this.noiseSource.stop(); } catch { /* noop */ }
      this.noiseSource.disconnect();
      this.noiseSource = null;
    }
    this.proceduralBus?.disconnect();
    this.proceduralBus = null;
    this.studioBus?.disconnect();
    this.studioBus = null;
    this.master?.disconnect();
    this.master = null;
    if (this.context && this.context.state !== 'closed') {
      void this.context.close().catch(() => {});
    }
    this.context = null;
  }
}
