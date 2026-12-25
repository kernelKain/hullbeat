import { describe, expect, it } from 'vitest';
import {
  createFlinchState,
  FLINCH_ENABLED,
  openFlinchWindow,
  stepFlinch,
} from './flinch';

describe('flinch tracking', () => {
  it('defaults FLINCH_ENABLED to false until live expression check passes', () => {
    expect(FLINCH_ENABLED).toBe(false);
    const s = openFlinchWindow(createFlinchState(), { nowMs: 1000, fear: 5, surprise: 5, pulseBpm: 70 });
    expect(s.window).toBeNull();
    const res = stepFlinch(s, { nowMs: 1500, fear: 60, surprise: 60, pulseBpm: 90 });
    expect(res.flinched).toBe(false);
    expect(res.state.count).toBe(0);
  });

  it('counts a flinch on +25 FEAR, +25 SURPRISE, or +4 BPM pulse within 3s of a scare when enabled', () => {
    // FEAR spike
    let s = openFlinchWindow(createFlinchState(true), { nowMs: 1000, fear: 10, surprise: 5, pulseBpm: 72 });
    let r = stepFlinch(s, { nowMs: 2200, fear: 36, surprise: 8, pulseBpm: 73 });
    expect(r.flinched).toBe(true);
    expect(r.state.count).toBe(1);
    expect(r.state.lastReason).toBe('FEAR');
    // Does not double count in same window
    r = stepFlinch(r.state, { nowMs: 2500, fear: 80, surprise: 80, pulseBpm: 90 });
    expect(r.flinched).toBe(false);
    expect(r.state.count).toBe(1);

    // SURPRISE spike
    s = openFlinchWindow(r.state, { nowMs: 5000, fear: 10, surprise: 12, pulseBpm: 72 });
    r = stepFlinch(s, { nowMs: 7900, fear: 12, surprise: 37, pulseBpm: 73 });
    expect(r.flinched).toBe(true);
    expect(r.state.count).toBe(2);
    expect(r.state.lastReason).toBe('SURPRISE');

    // PULSE +4 BPM spike
    s = openFlinchWindow(r.state, { nowMs: 10_000, fear: 10, surprise: 10, pulseBpm: 70 });
    r = stepFlinch(s, { nowMs: 12_500, fear: 10, surprise: 10, pulseBpm: 74 });
    expect(r.flinched).toBe(true);
    expect(r.state.count).toBe(3);
    expect(r.state.lastReason).toBe('PULSE');

    // After 3000 ms window expires, spike does not count
    s = openFlinchWindow(r.state, { nowMs: 20_000, fear: 10, surprise: 10, pulseBpm: 70 });
    r = stepFlinch(s, { nowMs: 23_100, fear: 80, surprise: 80, pulseBpm: 90 });
    expect(r.flinched).toBe(false);
    expect(r.state.count).toBe(3);
  });
});
