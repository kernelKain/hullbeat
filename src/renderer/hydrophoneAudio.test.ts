import { describe, expect, it, vi } from 'vitest';
import { HydrophoneAudio, type HydrophoneUpdate } from './hydrophoneAudio';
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
  start = vi.fn((_at: number) => {});
  stop = vi.fn((_at?: number) => {});
  onended: ((event: Event) => void) | null = null;
}

function setup(state: AudioContextState = 'running', musicMuted = true) {
  const gains: FakeGain[] = [];
  const filters: FakeFilter[] = [];
  const oscillators: FakeOscillator[] = [];
  const context = {
    currentTime: 2,
    state,
    destination: new FakeNode(),
    createGain: () => { const node = new FakeGain(); gains.push(node); return node; },
    createBiquadFilter: () => { const node = new FakeFilter(); filters.push(node); return node; },
    createOscillator: () => { const node = new FakeOscillator(); oscillators.push(node); return node; },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } satisfies AudioContextLike;
  const factory = vi.fn(() => context);
  const audio = new HydrophoneAudio(factory);
  if (musicMuted) audio.setMusicMuted(true);
  const update = (nowMs: number, overrides: Partial<HydrophoneUpdate> = {}) => {
    context.currentTime = 2 + nowMs / 1000;
    return audio.update({
      nowMs, pulseBpm: null, deltaBpm: null, sector: 1, predatorState: 'PATROL',
      predatorDist: 600, active: true, ...overrides,
    });
  };
  const frequencies = () => oscillators.slice(1).map((node) => node.frequency.setValueAtTime.mock.calls[0]?.[0]);
  const checkEnded = () => {
    for (const oscillator of oscillators.slice(1)) {
      expect(oscillator.onended).not.toBeNull();
      oscillator.onended?.(new Event('ended'));
      expect(oscillator.onended).toBeNull();
    }
    for (const node of [...oscillators.slice(1), ...gains.slice(2), ...filters.slice(1)]) {
      expect(node.disconnect).toHaveBeenCalledTimes(1);
    }
  };
  return { audio, update, factory, context, gains, filters, oscillators, frequencies, checkEnded };
}

describe('HydrophoneAudio', () => {
  it('keeps radio callouts independent of the SFX toggle and stops them on voice mute', () => {
    const { audio, frequencies, update } = setup();
    audio.setMuted(false);
    audio.setSfxMuted(true);
    update(100);
    audio.playTorpedoLaunch();
    expect(frequencies()).toEqual([]);
    expect(audio.announceRadio(['gate_alarm'], 100)?.id).toBe('gate_alarm');
    expect(frequencies().length).toBeGreaterThan(0);
    audio.setVoiceMuted(true);
    expect(audio.announceRadio(['extracted'], 1000, true)).toBeNull();
  });

  it('plays a short filtered metallic impact with a descending bass hit and releases its nodes', () => {
    const { audio, update, frequencies, oscillators, filters, checkEnded } = setup();
    audio.setMuted(false);
    update(0);
    audio.triggerHullImpact();
    expect(frequencies()).toEqual([315, 92]);
    expect(filters[1]?.type).toBe('bandpass');
    expect(oscillators[2]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(39);
    checkEnded();
  });

  it('plays a spaced, ascending oxygen pickup and releases its nodes', () => {
    const { audio, update, frequencies, oscillators, checkEnded } = setup();
    audio.setMuted(false);
    update(0);
    audio.triggerOxygenPickup();
    expect(frequencies()).toEqual([520, 690, 930]);
    expect(oscillators[2]?.start).toHaveBeenCalledWith(2.065);
    expect(oscillators[3]?.start).toHaveBeenCalledWith(2.13);
    checkEnded();
  });

  it('suppresses both gameplay cues if muted or inactive', () => {
    const { audio, update, factory, frequencies } = setup();
    const trigger = () => { audio.triggerHullImpact(); audio.triggerOxygenPickup(); };
    update(0);
    trigger();
    expect(factory).not.toHaveBeenCalled();
    audio.setMuted(false);
    update(25, { active: false });
    trigger();
    expect(frequencies()).toEqual([]);
  });

  it('allocates only on explicit unmute and resumes a suspended context on the gesture', () => {
    const { audio, context, factory, update } = setup('suspended');
    expect(audio.isMuted()).toBe(true);
    update(0);
    audio.triggerPing();
    audio.triggerCabinNoise();
    audio.triggerOutcome('EXTRACTED');
    audio.setMuted(true);
    expect(factory).not.toHaveBeenCalled();
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
    expect(context.resume).toHaveBeenCalledTimes(1);
    audio.setMuted(true);
    audio.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('routes its lazy hydrophone bed through a click-free master ramp', () => {
    const { audio, context, gains, filters, oscillators, update } = setup();
    update(0);
    audio.setMuted(false);
    expect(oscillators[0]?.type).toBe('triangle');
    expect(oscillators[0]?.frequency.setValueAtTime).toHaveBeenCalledWith(54, 2);
    expect(filters[0]?.type).toBe('lowpass');
    expect(filters[0]?.frequency.setValueAtTime).toHaveBeenCalledWith(140, 2);
    expect(oscillators[0]?.connect).toHaveBeenCalledWith(filters[0]);
    expect(filters[0]?.connect).toHaveBeenCalledWith(gains[1]);
    expect(gains[1]?.gain.setValueAtTime).toHaveBeenCalledWith(0.024, 2);
    expect(gains[1]?.connect).toHaveBeenCalledWith(gains[0]);
    expect(gains[0]?.connect).toHaveBeenCalledWith(context.destination);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 2, 0.018);
    audio.triggerPing();
    audio.setMuted(true);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 2, 0.018);
    for (const voice of gains.slice(2)) expect(voice.gain.cancelScheduledValues).toHaveBeenCalledWith(2);
    const count = oscillators.length;
    audio.triggerPing();
    audio.triggerCabinNoise();
    update(1000, { pulseBpm: 60 });
    expect(oscillators).toHaveLength(count);
  });

  it.each([[60, 1000], [120, 500], [200, 375], [20, 1500]])('paces the heartbeat at %i BPM every %i ms', (pulseBpm, interval) => {
    const { audio, update, frequencies, oscillators } = setup();
    audio.setMuted(false);
    update(0, { pulseBpm });
    expect(frequencies()).toEqual([62, 52]);
    expect(oscillators[2]?.start).toHaveBeenCalledWith(2.155);
    update(interval - 1, { pulseBpm });
    expect(frequencies()).toEqual([62, 52]);
    update(interval, { pulseBpm });
    expect(frequencies()).toEqual([62, 52, 62, 52]);
  });

  it('emphasizes a delta above eight BPM and resets the beat after an inactive period', () => {
    const { audio, update, gains, frequencies } = setup();
    audio.setMuted(false);
    update(0, { pulseBpm: 60, deltaBpm: 8 });
    update(1000, { pulseBpm: 60, deltaBpm: 9 });
    const quiet = gains[2]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] ?? 0;
    const elevated = gains[4]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] ?? 0;
    expect(elevated).toBeGreaterThan(quiet);
    update(1050, { active: false, pulseBpm: 60 });
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 3.05, 0.018);
    expect(gains[5]?.gain.cancelScheduledValues).toHaveBeenCalledWith(3.05);
    update(30_000, { active: false, pulseBpm: 60 });
    expect(frequencies()).toHaveLength(4);
    update(30_001, { pulseBpm: 60 });
    expect(frequencies()).toHaveLength(6);
  });

  it('exposes two stress pulse peaks on the same beat clock, even when muted', () => {
    const { update } = setup();
    const pulse = { pulseBpm: 60, deltaBpm: 8 };
    expect(update(0, pulse)).toBeGreaterThan(0.8);
    expect(update(120, pulse)).toBeLessThan(0.2);
    expect(update(155, pulse)).toBeGreaterThan(0.4);
    expect(update(900, pulse)).toBe(0);
    expect(update(1000, pulse)).toBeGreaterThan(0.8);
    expect(update(1001, { ...pulse, active: false })).toBe(0);
  });

  it('plays a harmonic sonar sweep and two increasingly dark, decaying echoes', () => {
    const { audio, update, frequencies, oscillators, gains, filters, checkEnded } = setup();
    audio.setMuted(false);
    update(0);
    audio.triggerPing();
    expect(frequencies()).toEqual([780, 1560, 780, 780]);
    expect(oscillators[1]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(500);
    expect(oscillators[2]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(1000);
    expect(oscillators[3]?.start.mock.calls[0]?.[0]).toBeCloseTo(2.26);
    expect(oscillators[4]?.start.mock.calls[0]?.[0]).toBeCloseTo(2.56);
    const peak = gains[2]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] ?? 0;
    expect(gains[4]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBeCloseTo(peak * 0.42, 5);
    expect(gains[5]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBeCloseTo(peak * 0.19, 5);
    expect(filters.slice(1).map(({ type }) => type)).toEqual(['lowpass', 'lowpass']);
    expect(filters[2]?.frequency.setValueAtTime.mock.calls[0]?.[0])
      .toBeLessThan(filters[1]?.frequency.setValueAtTime.mock.calls[0]?.[0] ?? 0);
    checkEnded();
  });

  it('plays the bandpassed two-tone cabin alert only during active audio', () => {
    const { audio, update, frequencies, oscillators, filters, checkEnded } = setup();
    audio.setMuted(false);
    update(0, { active: false });
    audio.triggerCabinNoise();
    expect(frequencies()).toEqual([]);
    update(100);
    audio.triggerCabinNoise();
    expect(frequencies()).toEqual([440, 520]);
    expect(oscillators[1]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(660);
    expect(oscillators[2]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(360);
    expect(filters.slice(1).map(({ type }) => type)).toEqual(['bandpass', 'bandpass']);
    checkEnded();
  });

  it.each([
    ['HUNT', 0, 240, 0.045],
    ['HUNT', 800, 480, 0.045],
    ['INVESTIGATE_ECHO', 0, 480, 0.028],
    ['PATROL', 0, 1100, 0.012],
    ['RETREAT', 0, 950, 0.009],
  ] as const)('schedules %s clicks at %i m after %i ms with controlled gain', (predatorState, predatorDist, interval, peak) => {
    const { audio, update, oscillators, filters, gains } = setup();
    const telemetry = { predatorState, predatorDist };
    audio.setMuted(false);
    update(0, telemetry);
    expect(filters[1]?.type).toBe('bandpass');
    expect(oscillators[1]?.frequency.setValueAtTime.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(1850);
    expect(oscillators[1]?.frequency.setValueAtTime.mock.calls[0]?.[0]).toBeLessThanOrEqual(2350);
    expect(oscillators[1]?.stop).toHaveBeenCalledWith(2.022);
    expect(gains[2]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(peak);
    update(interval - 1, telemetry);
    expect(oscillators).toHaveLength(2);
    update(interval, telemetry);
    expect(oscillators).toHaveLength(3);
  });

  it.each([
    ['PATROL', 340], ['RETREAT', 300], ['INVESTIGATE_ECHO', 420],
  ] as const)('keeps %s silent outside its audible range at %i m', (predatorState, predatorDist) => {
    const { audio, update, frequencies } = setup();
    audio.setMuted(false);
    update(0, { predatorState, predatorDist });
    update(2000, { predatorState, predatorDist });
    expect(frequencies()).toEqual([]);
  });

  it.each([[1, 10_500], [2, 8500], [3, 6800]] as const)('plays detuned pressure creaks in Sector %i every %i ms', (sector, interval) => {
    const { audio, update, frequencies, oscillators, filters, checkEnded } = setup();
    audio.setMuted(false);
    update(0, { sector });
    update(interval - 1, { sector });
    expect(frequencies()).toEqual([]);
    update(interval, { sector });
    expect(frequencies()).toEqual([66, 71]);
    expect(oscillators.slice(1).map(({ type }) => type)).toEqual(['sawtooth', 'triangle']);
    expect(oscillators[1]?.stop.mock.calls[0]?.[0]).toBeCloseTo(2 + interval / 1000 + 1.05);
    for (const filter of filters.slice(1)) {
      expect(filter.type).toBe('bandpass');
      expect(filter.frequency.setValueAtTime.mock.calls[0]?.[0]).toBe(210);
      expect(filter.Q.setValueAtTime.mock.calls[0]?.[0]).toBeGreaterThan(1);
    }
    checkEnded();
    update(interval * 2, { sector });
    expect(frequencies()).toEqual([66, 71, 66, 71]);
  });

  it('plays an ascending stinger through an inactive master and returns it to silence', () => {
    const { audio, update, frequencies, oscillators, gains, checkEnded } = setup();
    audio.setMuted(false);
    update(0);
    update(50, { active: false });
    audio.triggerOutcome('EXTRACTED');
    expect(frequencies()).toEqual([440, 660, 880]);
    expect(oscillators[2]?.start.mock.calls[0]?.[0]).toBeCloseTo(2.17);
    expect(oscillators[3]?.start.mock.calls[0]?.[0]).toBeCloseTo(2.29);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenCalledWith(1, 2.05, 0.018);
    const tail = gains[0]?.gain.setTargetAtTime.mock.calls.at(-1);
    expect(tail?.[0]).toBe(0);
    expect(tail?.[1]).toBeGreaterThan(2.29);
    checkEnded();
    update(1000, { active: false, pulseBpm: 70 });
    expect(frequencies()).toHaveLength(3);
  });

  it.each(['HULL_BREACH', 'O2_DEPLETED'] as const)('plays twin low descending voices for %s', (outcome) => {
    const { audio, update, frequencies, oscillators } = setup();
    audio.setMuted(false);
    update(0, { active: false });
    audio.triggerOutcome(outcome);
    expect(frequencies()).toEqual([118, 84]);
    expect(oscillators[1]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(34);
    expect(oscillators[2]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(28);
  });

  it('cancels a pending stinger on mute and never plays a muted or aborted outcome', () => {
    const { audio, update, frequencies, gains } = setup();
    audio.setMuted(false);
    update(0, { active: false });
    audio.triggerOutcome('ABORTED');
    expect(frequencies()).toEqual([]);
    audio.triggerOutcome('EXTRACTED');
    audio.setMuted(true);
    expect(gains[0]?.gain.cancelScheduledValues).toHaveBeenCalledWith(2);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 2, 0.018);
    expect(gains[4]?.gain.cancelScheduledValues).toHaveBeenCalledWith(2);
    audio.triggerOutcome('HULL_BREACH');
    expect(frequencies()).toEqual([440, 660, 880]);
  });

  it('stops ambient and pending voices and closes the context exactly once', () => {
    const { audio, context, factory, gains, filters, oscillators, update } = setup();
    audio.setMuted(false);
    update(0);
    audio.triggerPing();
    audio.dispose();
    audio.dispose();
    audio.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(oscillators[0]?.stop).toHaveBeenCalledTimes(1);
    expect(oscillators[4]?.stop).toHaveBeenCalledTimes(2);
    for (const node of [...gains, ...filters, ...oscillators]) expect(node.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('HydrophoneAudio Phase E — Foley, Combat SFX, Scare Stingers & Music', () => {
  it.each([
    ['switch', 1420],
    ['steer', 520],
    ['boost', 340],
    ['error', 220],
  ] as const)('plays crisp tactile key click foley for %s and releases nodes', (kind, expectedHz) => {
    const { audio, update, frequencies, checkEnded } = setup();
    audio.setMuted(false);
    update(0);
    audio.playKeyClick(kind);
    expect(frequencies()[0]).toBe(expectedHz);
    checkEnded();
  });

  it('plays thruster pulse, torpedo launch, explosion, flare deploy, and salvage pickup cues', () => {
    const { audio, update, frequencies, checkEnded } = setup();
    audio.setMuted(false);
    update(0);

    audio.playThrusterPulse();
    const afterThruster = frequencies().length;
    expect(afterThruster).toBeGreaterThanOrEqual(1);

    audio.playTorpedoLaunch();
    const afterTorpedo = frequencies().length;
    expect(afterTorpedo).toBeGreaterThan(afterThruster);

    audio.playExplosion(1.2);
    const afterExplosion = frequencies().length;
    expect(afterExplosion).toBeGreaterThan(afterTorpedo);

    audio.playFlareDeploy();
    const afterFlare = frequencies().length;
    expect(afterFlare).toBeGreaterThan(afterExplosion);

    audio.playSalvagePickup();
    expect(frequencies().length).toBeGreaterThan(afterFlare);
    checkEnded();
  });

  it.each(['ambush', 'silhouette', 'brownout'] as const)('plays %s scare stinger, ducks music, and releases nodes', (type) => {
    const { audio, update, oscillators, gains } = setup('running', false);
    audio.setMuted(false);
    update(100, { active: true });
    const before = oscillators.length;
    audio.playScareStinger(type);
    expect(oscillators.length).toBeGreaterThan(before);
    // Music bus (gains[2]) is ducked to 0 for the scare stinger
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);
    for (const osc of oscillators.slice(before)) {
      expect(osc.onended).not.toBeNull();
      osc.onended?.(new Event('ended'));
      expect(osc.onended).toBeNull();
      expect(osc.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it('integrates AbyssalMusic by default on unmute, supports setMusicMuted, and disposes cleanly', () => {
    const { audio, update, gains, filters, oscillators, context } = setup('running', false);
    expect(audio.isMusicMuted()).toBe(false);
    audio.setMuted(false);
    update(0, { active: true, predatorState: 'HUNT', predatorDist: 75, deltaBpm: 14 });
    // 1 bed oscillator + 5 music drone oscillators + hunt/tension transient voices
    expect(oscillators.length).toBeGreaterThanOrEqual(6);
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);

    audio.setMusicMuted(true);
    expect(audio.isMusicMuted()).toBe(true);
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);

    audio.setMusicMuted(false);
    expect(audio.isMusicMuted()).toBe(false);
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);

    audio.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
    for (const node of [...gains, ...filters, ...oscillators]) {
      expect(node.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it('auto-unlocks on first dive gesture unless user explicitly muted', () => {
    const { audio } = setup('running', false);
    expect(audio.isMuted()).toBe(true);
    audio.unlockOnGesture();
    expect(audio.isMuted()).toBe(false);

    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
    audio.unlockOnGesture();
    expect(audio.isMuted()).toBe(true);

    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
  });

  it('suppresses all Phase E cues when muted or inactive', () => {
    const { audio, update, factory, frequencies } = setup();
    const fireAll = () => {
      audio.playKeyClick('switch');
      audio.playThrusterPulse();
      audio.playTorpedoLaunch();
      audio.playExplosion(1);
      audio.playFlareDeploy();
      audio.playSalvagePickup();
      audio.playScareStinger('ambush');
    };
    update(0);
    fireAll();
    expect(factory).not.toHaveBeenCalled();

    audio.setMuted(false);
    update(50, { active: false });
    fireAll();
    expect(frequencies()).toEqual([]);
  });

  it('cuts music for 700 ms as a silence scare right when Leviathan crosses into lunge range', () => {
    const { audio, update, gains } = setup('running', false);
    audio.setMuted(false);
    update(100, { predatorState: 'HUNT', predatorDist: 130 });
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);
    update(200, { predatorState: 'HUNT', predatorDist: 75 });
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0);
    update(950, { predatorState: 'HUNT', predatorDist: 75 });
    expect(gains[2]?.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(1);
  });
});
