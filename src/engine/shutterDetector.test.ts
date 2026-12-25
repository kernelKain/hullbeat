import { describe, expect, it } from 'vitest';
import { calibrateEarThresholds, DEFAULT_EAR_THRESHOLDS, ShutterDetector } from './shutterDetector';

function eyes(monoMs: number, earScore: number | null = 0.16, isBlinking: boolean | null = false) {
  return { monoMs, earScore, isBlinking };
}

describe('ShutterDetector', () => {
  it('confirms an actual reopening on the next frame and never fires on a borderline release', () => {
    const shutter = new ShutterDetector();
    for (let t = 0; t < 500; t += 33) shutter.update(eyes(t));
    expect(shutter.update(eyes(528, 0.29))?.fired).toBe(false);
    expect(shutter.update(eyes(561, 0.29))).toMatchObject({ eyesClosed: false, fired: false });
  });
  it('fires exactly at a continuous 500 ms EAR hold', () => {
    const shutter = new ShutterDetector();
    for (let monoMs = 0; monoMs < 500; monoMs += 100) {
      expect(shutter.update(eyes(monoMs))).toMatchObject({ state: 'SHUTTER_ARMED', fired: false });
    }
    expect(shutter.update(eyes(499))?.fired).toBe(false);
    expect(shutter.update(eyes(500))).toEqual({
      monoMs: 500,
      state: 'PING_FIRED',
      fired: true,
      active: true,
      eyesClosed: true,
      cooldownRemainingMs: 6_000,
    });
  });

  it.each([
    [500, true],
    [600, true],
    [601, false],
  ])('recognizes a second onset at %i ms only within the double-blink window', (secondOnset, fired) => {
    const shutter = new ShutterDetector();
    expect(shutter.update(eyes(0))?.fired).toBe(false);
    expect(shutter.update(eyes(180, 0.26))).toMatchObject({ state: 'EYES_OPEN', fired: false });
    expect(shutter.update(eyes(secondOnset))?.fired).toBe(fired);
  });

  it('does not count a 300 ms closure as the first short blink', () => {
    const shutter = new ShutterDetector();
    shutter.update(eyes(0));
    shutter.update(eyes(150));
    expect(shutter.update(eyes(300, 0.26))?.state).toBe('EYES_OPEN');
    expect(shutter.update(eyes(500))).toMatchObject({ state: 'SHUTTER_ARMED', fired: false });
  });

  it('uses EAR hysteresis and does not count native blink when EAR is valid', () => {
    const shutter = new ShutterDetector();
    expect(shutter.update(eyes(0, 0.20, true))?.state).toBe('EYES_OPEN');
    expect(shutter.update(eyes(100, 0.19))?.state).toBe('SHUTTER_ARMED');
    expect(shutter.update(eyes(200, 0.22))?.state).toBe('SHUTTER_ARMED');
    expect(shutter.update(eyes(300, 0.221, true))?.state).toBe('EYES_OPEN');
    expect(shutter.update(eyes(400, 0.20, true))).toMatchObject({ state: 'EYES_OPEN', fired: false });
  });

  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.51])(
    'uses native blink with unavailable or invalid EAR (%s)',
    (earScore) => {
      const shutter = new ShutterDetector();
      expect(shutter.update(eyes(0, earScore, true))?.state).toBe('SHUTTER_ARMED');
      expect(shutter.update(eyes(150, earScore, false))?.state).toBe('EYES_OPEN');
      expect(shutter.update(eyes(300, earScore, true))?.fired).toBe(true);
    },
  );

  it('keeps SPACE sonar active for 4 seconds and rejects another press until 6 seconds', () => {
    const shutter = new ShutterDetector();
    expect(shutter.update({ ...eyes(0, null, null), spacePressed: true })?.fired).toBe(true);
    expect(shutter.update(eyes(3_999, null, null))).toMatchObject({
      state: 'COOLDOWN', active: true, fired: false, cooldownRemainingMs: 2_001,
    });
    expect(shutter.update(eyes(4_000, null, null))?.active).toBe(false);
    expect(shutter.update({ ...eyes(5_999, null, null), spacePressed: true })).toMatchObject({
      state: 'COOLDOWN', active: false, fired: false, cooldownRemainingMs: 1,
    });
    expect(shutter.update({ ...eyes(6_000, null, null), spacePressed: true })?.fired).toBe(true);
  });

  it('does not re-fire held eyes after cooldown, even across missing evidence', () => {
    const shutter = new ShutterDetector();
    for (let monoMs = 0; monoMs < 500; monoMs += 100) shutter.update(eyes(monoMs));
    expect(shutter.update(eyes(500))?.fired).toBe(true);
    shutter.update(eyes(6_300, null, null));
    shutter.update(eyes(6_400, 0.20));
    for (let monoMs = 6_500; monoMs <= 7_100; monoMs += 100) {
      expect(shutter.update(eyes(monoMs))?.fired).toBe(false);
    }
    expect(shutter.update(eyes(7_200, 0.26))?.state).toBe('EYES_OPEN');
    for (let monoMs = 7_300; monoMs < 7_800; monoMs += 100) shutter.update(eyes(monoMs));
    expect(shutter.update(eyes(7_800))?.fired).toBe(true);
  });

  it('suppresses a closure that begins during cooldown and remains closed', () => {
    const shutter = new ShutterDetector();
    shutter.update({ ...eyes(0, 0.26), spacePressed: true });
    expect(shutter.update(eyes(5_999))?.state).toBe('COOLDOWN');
    for (let monoMs = 6_000; monoMs <= 6_600; monoMs += 100) {
      expect(shutter.update(eyes(monoMs))?.fired).toBe(false);
    }
  });

  it('accepts a fresh closure at the exact cooldown boundary after a release', () => {
    const shutter = new ShutterDetector();
    shutter.update({ ...eyes(0), spacePressed: true });
    shutter.update(eyes(5_999, 0.26));
    expect(shutter.update(eyes(6_000))).toMatchObject({
      state: 'SHUTTER_ARMED', fired: false, cooldownRemainingMs: 0,
    });
    for (let monoMs = 6_100; monoMs < 6_500; monoMs += 100) shutter.update(eyes(monoMs));
    expect(shutter.update(eyes(6_500))?.fired).toBe(true);
  });

  it('does not bridge a hold or count a blink across unavailable eye data', () => {
    const shutter = new ShutterDetector();
    shutter.update(eyes(0));
    expect(shutter.update(eyes(100, null, null))?.state).toBe('EYES_OPEN');
    for (let monoMs = 200; monoMs < 700; monoMs += 100) {
      expect(shutter.update(eyes(monoMs))?.fired).toBe(false);
    }
    expect(shutter.update(eyes(700))?.fired).toBe(true);
  });

  it('restarts held evidence after a gap over 200 ms but not at 200 ms', () => {
    const shutter = new ShutterDetector();
    shutter.update(eyes(0));
    shutter.update(eyes(200));
    expect(shutter.update(eyes(401))?.fired).toBe(false);
    expect(shutter.update(eyes(601))?.fired).toBe(false);
    expect(shutter.update(eyes(801))?.fired).toBe(false);
    expect(shutter.update(eyes(901))?.fired).toBe(true);
  });

  it('does not count a short first blink when continuity was lost before reopening', () => {
    const shutter = new ShutterDetector();
    shutter.update(eyes(0));
    expect(shutter.update(eyes(250, 0.26))?.fired).toBe(false);
    expect(shutter.update(eyes(300))?.fired).toBe(false);
  });

  it('rejects negative, nonfinite, duplicate and out-of-order inputs without altering a hold', () => {
    const shutter = new ShutterDetector();
    expect(shutter.update(eyes(-1))).toBeNull();
    expect(shutter.update(eyes(Number.NaN))).toBeNull();
    expect(shutter.update(eyes(Number.POSITIVE_INFINITY))).toBeNull();
    expect(shutter.update(eyes(0))?.monoMs).toBe(0);
    shutter.update(eyes(200));
    expect(shutter.update({ ...eyes(200, 0.26), spacePressed: true })).toBeNull();
    expect(shutter.update(eyes(199, 0.26))).toBeNull();
    shutter.update(eyes(400));
    expect(shutter.update(eyes(500))?.fired).toBe(true);
  });

  it('calibrates per-player close/open thresholds from median open EAR clamped to 0.12-0.26 (B7)', () => {
    expect(DEFAULT_EAR_THRESHOLDS).toEqual({ close: 0.19, open: 0.22 });
    expect(calibrateEarThresholds([])).toBeNull();
    expect(calibrateEarThresholds([0.28, 0.30, 0.32])).toEqual({ close: 0.204, open: 0.24 });
    expect(calibrateEarThresholds([0.15, 0.15, 0.15])).toEqual({ close: 0.12, open: 0.12 });
    expect(calibrateEarThresholds([0.42, 0.45, 0.44])).toEqual({ close: 0.26, open: 0.26 });
    const calibrated = new ShutterDetector(calibrateEarThresholds([0.30, 0.30, 0.30]));
    expect(calibrated.update(eyes(0, 0.20))?.state).toBe('SHUTTER_ARMED');
    expect(calibrated.update(eyes(100, 0.23))?.state).toBe('SHUTTER_ARMED');
    expect(calibrated.update(eyes(200, 0.25))?.state).toBe('EYES_OPEN');
  });

  it('never fires for 60 seconds of isolated synthetic blinks', () => {
    const shutter = new ShutterDetector();
    for (let monoMs = 0; monoMs < 60_000; monoMs += 100) {
      const earScore = monoMs % 1_000 === 0 ? 0.16 : 0.26;
      expect(shutter.update(eyes(monoMs, earScore))?.fired).toBe(false);
    }
  });
});
