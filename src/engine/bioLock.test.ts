import { describe, expect, it } from 'vitest';
import { createBioLock, HOLD_MS, pickSignals, SIGNAL_DROPOUT_REPLACE_MS, stepBioLock } from './bioLock';

describe('bioLock', () => {
  it('keeps four separate actions when both vital steps drop out', () => {
    let lock = createBioLock(['VOICE', 'PULSE', 'EYES', 'BREATH'], 4500);
    const working = { EYES: true, VOICE: true, PULSE: false, BREATH: false };
    for (const signal of ['VOICE', 'EYES', 'VOICE', 'EYES'] as const) {
      lock = stepBioLock(lock, { dtMs: 2000, held: { ...working, EYES: false, VOICE: false }, working });
      expect(lock.steps[lock.index]).toBe(signal);
      lock = stepBioLock(lock, { dtMs: HOLD_MS[signal], held: { ...working, EYES: signal === 'EYES', VOICE: signal === 'VOICE' }, working });
    }
    expect(lock.open).toBe(true);
  });
  it('breaks a continuous hold when the stream drops', () => {
    const held = { PULSE: true, BREATH: true, EYES: false, VOICE: false };
    const lock = stepBioLock(createBioLock(['PULSE'], 5000), { dtMs: 2400, held });
    const gap = stepBioLock(lock, { dtMs: 300, held, working: { ...held, PULSE: false } });
    expect(stepBioLock(gap, { dtMs: 100, held }).open).toBe(false);
  });
  it('never opens without the requested signals', () => {
    let lock = createBioLock(['EYES', 'VOICE'], 4500);
    for (let t = 0; t < 60_000; t += 50) {
      lock = stepBioLock(lock, {
        dtMs: 50,
        held: { EYES: false, VOICE: false, BREATH: true, PULSE: true },
      });
    }
    expect(lock.open).toBe(false);
    expect(lock.failures).toBeGreaterThan(0);
  });

  it('only asks for signals that are working and never repeats consecutive steps', () => {
    const steps = pickSignals(4, { EYES: true, VOICE: true, BREATH: false, PULSE: false }, 7);
    expect(steps).toHaveLength(4);
    expect(steps.every((s) => s === 'EYES' || s === 'VOICE')).toBe(true);
    expect(steps.some((s, i) => s === steps[i - 1])).toBe(false);
  });

  it('opens in sequence when each requested signal is held for HOLD_MS', () => {
    let lock = createBioLock(['EYES', 'VOICE'], 5000);
    for (let t = 0; t < HOLD_MS.EYES; t += 50) {
      lock = stepBioLock(lock, {
        dtMs: 50,
        held: { EYES: true, VOICE: false, BREATH: false, PULSE: false },
      });
    }
    expect(lock.index).toBe(1);
    expect(lock.open).toBe(false);
    for (let t = 0; t < HOLD_MS.VOICE; t += 50) {
      lock = stepBioLock(lock, {
        dtMs: 50,
        held: { EYES: false, VOICE: true, BREATH: false, PULSE: false },
      });
    }
    expect(lock.open).toBe(true);
    expect(lock.failures).toBe(0);
  });

  it('replaces a breath or pulse step with EYES or VOICE after 2s of signal dropout', () => {
    let lock = createBioLock(['EYES', 'BREATH'], 6000);
    // Complete step 0 (EYES)
    for (let t = 0; t < HOLD_MS.EYES; t += 50) {
      lock = stepBioLock(lock, {
        dtMs: 50,
        held: { EYES: true, VOICE: false, BREATH: false, PULSE: false },
        working: { EYES: true, VOICE: true, BREATH: true, PULSE: true },
      });
    }
    expect(lock.steps[lock.index]).toBe('BREATH');
    // Drop breath signal for 2 seconds
    for (let t = 0; t < SIGNAL_DROPOUT_REPLACE_MS; t += 50) {
      lock = stepBioLock(lock, {
        dtMs: 50,
        held: { EYES: false, VOICE: false, BREATH: false, PULSE: false },
        working: { EYES: true, VOICE: true, BREATH: false, PULSE: true },
      });
    }
    expect(lock.steps[lock.index]).toBe('VOICE');
    expect(lock.failures).toBe(0);
  });
});
