import { describe, expect, it, vi } from 'vitest';
import { AbyssalMusic, computeAbyssalLayers, type AbyssalMusicUpdate } from './abyssalMusic';
import type { AudioAssetBank } from './audioAssets';
import type { AudioContextLike } from './starterAudio';

class FakeParam {
  setValueAtTime = vi.fn((_value: number, _at: number) => {});
  setTargetAtTime = vi.fn((_value: number, _at: number, _timeConstant: number) => {});
  exponentialRampToValueAtTime = vi.fn((_value: number, _at: number) => {});
  cancelScheduledValues = vi.fn((_at: number) => {});
}

class FakeNode {
  connect = vi.fn((_node: FakeNode) => {});
  disconnect = vi.fn();
}

class FakeGain extends FakeNode { gain = new FakeParam(); }
class FakeFilter extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
}
class FakeOscillator extends FakeNode {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  start = vi.fn((_at?: number) => {});
  stop = vi.fn((_at?: number) => {});
  onended: ((event: Event) => void) | null = null;
}

function setup(state: AudioContextState = 'running', bank?: Pick<AudioAssetBank, 'playStem'>) {
  const gains: FakeGain[] = [];
  const filters: FakeFilter[] = [];
  const oscillators: FakeOscillator[] = [];
  const destination = new FakeNode();
  const context = {
    currentTime: 5,
    state,
    destination,
    createGain: () => { const node = new FakeGain(); gains.push(node); return node; },
    createBiquadFilter: () => { const node = new FakeFilter(); filters.push(node); return node; },
    createOscillator: () => { const node = new FakeOscillator(); oscillators.push(node); return node; },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } satisfies AudioContextLike;

  const music = new AbyssalMusic(context, destination, bank);
  const update = (nowMs: number, overrides: Partial<AbyssalMusicUpdate> = {}) => {
    context.currentTime = 5 + nowMs / 1000;
    music.update({
      nowMs,
      sector: 1,
      predatorState: 'PATROL',
      predatorDist: 600,
      deltaBpm: 0,
      active: true,
      ...overrides,
    });
  };
  return { music, update, context, destination, gains, filters, oscillators };
}

describe('computeAbyssalLayers', () => {
  it('computes exploration, tension, and hunt intensities from sector, predator, and deltaBpm', () => {
    const calm = computeAbyssalLayers({
      sector: 1, predatorState: 'PATROL', predatorDist: 500, deltaBpm: 2, active: true,
    });
    expect(calm.exploration).toBe(1);
    expect(calm.tension).toBe(0);
    expect(calm.hunt).toBe(0);

    const investigating = computeAbyssalLayers({
      sector: 2, predatorState: 'INVESTIGATE_ECHO', predatorDist: 210, deltaBpm: 4, active: true,
    });
    expect(investigating.tension).toBeGreaterThanOrEqual(0.65);
    expect(investigating.hunt).toBe(0);

    const hunting = computeAbyssalLayers({
      sector: 3, predatorState: 'HUNT', predatorDist: 90, deltaBpm: 16, active: true,
    });
    expect(hunting.tension).toBe(1);
    expect(hunting.hunt).toBeGreaterThanOrEqual(0.85);

    const panicOnly = computeAbyssalLayers({
      sector: 1, predatorState: 'PATROL', predatorDist: 500, deltaBpm: 18, active: true,
    });
    expect(panicOnly.hunt).toBeGreaterThan(0.4);
  });
});

describe('AbyssalMusic', () => {
  it('crossfades a loaded exploration stem while missing hunt layers remain procedural', () => {
    const stop = vi.fn();
    const bank = { playStem: vi.fn((id) => id === 'ambient_deep' ? { durationMs: 1000, stop } : null) };
    const { music, update, gains } = setup('running', bank);
    update(0, { predatorState: 'HUNT' });
    expect(bank.playStem).toHaveBeenCalledWith('ambient_deep', expect.anything(), 0);
    expect(gains[1]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);
    expect(gains[3]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);
    expect(gains[4]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);
    music.dispose();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('starts silent until active and ramps cleanly via setTargetAtTime', () => {
    const { music, update, gains, filters, oscillators, destination } = setup();
    const bus = gains[0];
    expect(bus?.connect).toHaveBeenCalledWith(destination);
    expect(bus?.gain.setValueAtTime).toHaveBeenCalledWith(0, 5);
    expect(oscillators).toHaveLength(5);
    expect(oscillators.slice(0, 3).map((o) => o.frequency.setValueAtTime.mock.calls[0]?.[0]))
      .toEqual([36.71, 55, 77.78]);
    expect(filters[0]?.type).toBe('lowpass');

    update(0, { active: false });
    expect(bus?.gain.setTargetAtTime).not.toHaveBeenCalledWith(1, expect.any(Number), expect.any(Number));

    update(100, { active: true });
    expect(bus?.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 5.1, expect.any(Number));
    expect(music.getLayerLevels().exploration).toBe(1);
  });

  it('modulates the exploration low-pass filter at 0.07 Hz and spawns echoing abyssal harmonics', () => {
    const { update, filters, oscillators } = setup();
    update(0, { sector: 1, predatorDist: 600 });
    const f0 = filters[0]?.frequency.setTargetAtTime.mock.calls.at(-1)?.[0] ?? 0;
    update(3571, { sector: 1, predatorDist: 600 }); // ~quarter period of 0.07 Hz
    const f1 = filters[0]?.frequency.setTargetAtTime.mock.calls.at(-1)?.[0] ?? 0;
    expect(f1).toBeGreaterThan(f0 + 30);

    const beforeBell = oscillators.length;
    update(8000, { sector: 1, predatorDist: 600 });
    expect(oscillators.length).toBeGreaterThan(beforeBell);
  });

  it('crossfades tension 110 BPM ostinato and hunt tritone/percussion layers dynamically', () => {
    const { music, update, gains, oscillators } = setup();
    update(0, { predatorState: 'PATROL', predatorDist: 500, deltaBpm: 0 });
    const tensionGain = gains[2];
    const huntGain = gains[3];
    expect(music.getLayerLevels().tension).toBe(0);
    expect(music.getLayerLevels().hunt).toBe(0);

    const baselineCount = oscillators.length;
    update(600, { predatorState: 'INVESTIGATE_ECHO', predatorDist: 180, deltaBpm: 3 });
    expect(music.getLayerLevels().tension).toBeGreaterThanOrEqual(0.65);
    expect(tensionGain?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);
    expect(oscillators.length).toBeGreaterThan(baselineCount);

    const beforeHunt = oscillators.length;
    update(1200, { predatorState: 'HUNT', predatorDist: 80, deltaBpm: 16 });
    expect(music.getLayerLevels().hunt).toBeGreaterThanOrEqual(0.85);
    expect(huntGain?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBeGreaterThan(0);
    expect(oscillators.length).toBeGreaterThan(beforeHunt);
  });

  it('supports duckForScare silence drop and restores smoothly after durationMs', () => {
    const { music, update, gains } = setup();
    const bus = gains[0];
    update(1000, { active: true });
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);

    music.duckForScare(900);
    expect(music.isDucked()).toBe(true);
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);

    update(1500, { active: true });
    expect(music.isDucked()).toBe(true);
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);

    update(1950, { active: true });
    expect(music.isDucked()).toBe(false);
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);
  });

  it('supports independent setMusicEnabled toggle without disturbing master state', () => {
    const { music, update, gains, oscillators } = setup();
    const bus = gains[0];
    expect(music.isMusicEnabled()).toBe(true);
    update(0, { active: true, predatorState: 'HUNT', predatorDist: 70 });
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);

    music.setMusicEnabled(false);
    expect(music.isMusicEnabled()).toBe(false);
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);

    const countWhenDisabled = oscillators.length;
    update(1000, { active: true, predatorState: 'HUNT', predatorDist: 70 });
    expect(oscillators.length).toBe(countWhenDisabled);

    music.setMusicEnabled(true);
    expect(music.isMusicEnabled()).toBe(true);
    expect(bus?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);
  });

  it('disconnects and stops all persistent and transient nodes cleanly on dispose', () => {
    const { music, update, gains, filters, oscillators, context } = setup();
    update(0, { active: true, predatorState: 'HUNT', predatorDist: 70 });
    update(600, { active: true, predatorState: 'HUNT', predatorDist: 70 });
    music.dispose();
    music.dispose();
    expect(context.close).not.toHaveBeenCalled();
    for (const osc of oscillators.slice(0, 5)) {
      expect(osc.stop).toHaveBeenCalledTimes(1);
      expect(osc.disconnect).toHaveBeenCalledTimes(1);
    }
    for (const node of [...gains, ...filters]) {
      expect(node.disconnect).toHaveBeenCalledTimes(1);
    }
  });
});
