import { describe, expect, it, vi } from 'vitest';
import { StarterAudio, type AudioContextLike } from './starterAudio';

class FakeParam {
  setValueAtTime = vi.fn((_value: number, _at: number) => this);
  setTargetAtTime = vi.fn((_value: number, _at: number, _timeConstant: number) => this);
  exponentialRampToValueAtTime = vi.fn((_value: number, _at: number) => this);
  cancelScheduledValues = vi.fn((_at: number) => this);
}

class FakeNode {
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeOscillator extends FakeNode {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  start = vi.fn();
  stop = vi.fn();
  onended: ((event: Event) => void) | null = null;
}

function setup() {
  const gains: (FakeNode & { gain: FakeParam })[] = [];
  const oscillators: FakeOscillator[] = [];
  const filters: (FakeNode & { type: BiquadFilterType; frequency: FakeParam })[] = [];
  const context = {
    currentTime: 2,
    state: 'running',
    destination: new FakeNode(),
    createGain() {
      const node = Object.assign(new FakeNode(), { gain: new FakeParam() });
      gains.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = Object.assign(new FakeNode(), { type: 'lowpass' as BiquadFilterType, frequency: new FakeParam() });
      filters.push(node);
      return node;
    },
    createOscillator() {
      const node = new FakeOscillator();
      oscillators.push(node);
      return node;
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } satisfies AudioContextLike;
  const factory = vi.fn(() => context);
  const audio = new StarterAudio(factory);
  const update = (nowMs: number, pulseBpm: number | null = 60, active = true, deltaBpm = 0) =>
    audio.update({ nowMs, pulseBpm, deltaBpm, active });
  return { audio, context, factory, filters, gains, oscillators, update };
}

describe('StarterAudio', () => {
  it('starts muted and allocates audio only after an unmute gesture', () => {
    const { audio, update, factory } = setup();
    expect(audio.isMuted()).toBe(true);
    update(0);
    audio.triggerPing();
    audio.setMuted(true);
    expect(factory).not.toHaveBeenCalled();
    audio.setMuted(false);
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('routes a filtered 54 Hz bed through a smoothly ramped master gain', () => {
    const { audio, context, filters, gains, oscillators, update } = setup();
    update(0, null);
    audio.setMuted(false);
    expect(oscillators[0]?.frequency.setValueAtTime).toHaveBeenCalledWith(54, 2);
    expect(filters[0]?.frequency.setValueAtTime).toHaveBeenCalledWith(140, 2);
    expect(oscillators[0]?.connect).toHaveBeenCalledWith(filters[0]);
    expect(filters[0]?.connect).toHaveBeenCalledWith(gains[1]);
    expect(gains[1]?.gain.setValueAtTime).toHaveBeenCalledWith(0.025, 2);
    expect(gains[0]?.connect).toHaveBeenCalledWith(context.destination);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 2, 0.04);
    audio.setMuted(true);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 2, 0.04);
  });

  it('schedules two descending pulses 155 ms apart and repeats at the clamped BPM interval', () => {
    const { audio, context, oscillators, update } = setup();
    audio.setMuted(false);
    update(0, 200);
    expect(oscillators[1]?.frequency.setValueAtTime).toHaveBeenCalledWith(62, 2);
    expect(oscillators[2]?.frequency.setValueAtTime).toHaveBeenCalledWith(52, 2.155);
    expect(oscillators[1]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(38);
    expect(oscillators[2]?.frequency.exponentialRampToValueAtTime.mock.calls[0]?.[0]).toBe(34);
    update(374, 200);
    expect(oscillators).toHaveLength(3);
    context.currentTime = 2.375;
    update(375, 200);
    expect(oscillators).toHaveLength(5);
    expect(oscillators[3]?.start).toHaveBeenCalledWith(2.375);
  });

  it('makes the heartbeat stronger above a positive 8 BPM delta', () => {
    const { audio, gains, update } = setup();
    audio.setMuted(false);
    update(0, 60, true, 8);
    update(1000, 60, true, 9);
    const quiet = gains[2]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] ?? 0;
    const elevated = gains[4]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0] ?? 0;
    expect(quiet).toBeGreaterThan(0);
    expect(elevated).toBeGreaterThan(quiet);
  });

  it('silences paused or stale audio and does not schedule a backlog on recovery', () => {
    const { audio, gains, oscillators, update } = setup();
    audio.setMuted(false);
    update(0);
    update(25, 60, false);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 2, 0.04);
    expect(gains[3]?.gain.cancelScheduledValues).toHaveBeenCalledWith(2);
    update(4500, 60, false);
    audio.triggerPing();
    expect(oscillators).toHaveLength(3);
    update(5000);
    expect(gains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 2, 0.04);
    expect(oscillators).toHaveLength(5);
  });

  it('plays a ping with a harmonic and disconnects each transient node on end', () => {
    const { audio, gains, oscillators, update } = setup();
    audio.setMuted(false);
    update(0, null);
    audio.triggerPing();
    expect(oscillators[1]?.frequency.setValueAtTime).toHaveBeenCalledWith(760, 2);
    expect(oscillators[2]?.frequency.setValueAtTime).toHaveBeenCalledWith(1520, 2);
    for (const [i, oscillator] of oscillators.slice(1).entries()) {
      oscillator.onended?.(new Event('ended'));
      expect(oscillator.disconnect).toHaveBeenCalledTimes(1);
      expect(gains[i + 2]?.disconnect).toHaveBeenCalledTimes(1);
      expect(oscillator.onended).toBeNull();
    }
  });

  it('disposes ambient and pending nodes safely and closes the context only once', () => {
    const { audio, context, factory, filters, gains, oscillators, update } = setup();
    audio.setMuted(false);
    update(0);
    audio.dispose();
    audio.dispose();
    audio.setMuted(false);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(oscillators[0]?.stop).toHaveBeenCalledTimes(1);
    expect(oscillators).toHaveLength(3);
    for (const node of [...gains, ...filters, ...oscillators]) expect(node.disconnect).toHaveBeenCalledTimes(1);
  });
});
