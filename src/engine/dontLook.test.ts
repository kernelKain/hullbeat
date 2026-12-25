import { describe, expect, it } from 'vitest';
import {
  createDontLookState,
  DONT_LOOK_EYES_OPEN_STRIKE_MS,
  DONT_LOOK_FACE_LOSS_GRACE_MS,
  DONT_LOOK_PASS_MS,
  DONT_LOOK_WARN_MS,
  stepDontLook,
  triggerDontLook,
} from './dontLook';

describe('dontLook encounter state machine', () => {
  it('progresses WARN (2.5s) -> PASS (3/4/5/6s by difficulty) -> CLEAR when eyes stay closed', () => {
    expect(DONT_LOOK_PASS_MS).toEqual({
      casual: 3000,
      tryhard: 3000,
      no_mercy: 4000,
      skill_issue: 5000,
      touch_grass: 6000,
    });
    let s = triggerDontLook(createDontLookState(), 1000, 'tryhard');
    expect(s.phase).toBe('WARN');

    // During WARN, eyes can still be open while player reads warning
    let r = stepDontLook(s, { dtMs: DONT_LOOK_WARN_MS - 100, nowMs: 3400, eyesClosed: false, facePresent: true });
    expect(r.state.phase).toBe('WARN');
    r = stepDontLook(r.state, { dtMs: 100, nowMs: 3500, eyesClosed: true, facePresent: true });
    expect(r.state.phase).toBe('PASS');

    r = stepDontLook(r.state, { dtMs: 2900, nowMs: 6400, eyesClosed: true, facePresent: true });
    expect(r.state.phase).toBe('PASS');
    expect(r.justCleared).toBe(false);

    r = stepDontLook(r.state, { dtMs: 150, nowMs: 6550, eyesClosed: true, facePresent: true });
    expect(r.state.phase).toBe('CLEAR');
    expect(r.justCleared).toBe(true);
    expect(r.state.clears).toBe(1);
  });

  it('strikes if eyes open for more than 180 ms during PASS, but tolerates <= 180 ms flicker', () => {
    let s = triggerDontLook(createDontLookState(), 0, 'no_mercy');
    s = stepDontLook(s, { dtMs: DONT_LOOK_WARN_MS, nowMs: 2500, eyesClosed: true, facePresent: true }).state;
    expect(s.phase).toBe('PASS');

    // 150 ms open flicker does not strike
    let r = stepDontLook(s, { dtMs: 150, nowMs: 2650, eyesClosed: false, facePresent: true });
    expect(r.state.phase).toBe('PASS');
    expect(r.justStruck).toBe(false);

    // Closing eyes resets eyesOpenMs
    r = stepDontLook(r.state, { dtMs: 100, nowMs: 2750, eyesClosed: true, facePresent: true });
    expect(r.state.eyesOpenMs).toBe(0);

    // Opening > 180 ms strikes immediately
    r = stepDontLook(r.state, { dtMs: DONT_LOOK_EYES_OPEN_STRIKE_MS + 10, nowMs: 2940, eyesClosed: false, facePresent: true });
    expect(r.state.phase).toBe('STRIKE');
    expect(r.justStruck).toBe(true);
    expect(r.state.strikes).toBe(1);
  });

  it('pauses PASS timer during face loss for up to 1s, then strikes if face stays lost', () => {
    let s = triggerDontLook(createDontLookState(), 0, 'skill_issue');
    s = stepDontLook(s, { dtMs: DONT_LOOK_WARN_MS, nowMs: 2500, eyesClosed: true, facePresent: true }).state;
    s = stepDontLook(s, { dtMs: 1500, nowMs: 4000, eyesClosed: true, facePresent: true }).state;
    expect(s.phaseElapsedMs).toBe(1500);

    // Lose face for 800 ms: timer pauses at 1500 ms, no strike
    let r = stepDontLook(s, { dtMs: 800, nowMs: 4800, eyesClosed: false, facePresent: false });
    expect(r.state.phase).toBe('PASS');
    expect(r.state.phaseElapsedMs).toBe(1500);
    expect(r.justStruck).toBe(false);

    // Face returns before 1000 ms: resumes cleanly
    r = stepDontLook(r.state, { dtMs: 500, nowMs: 5300, eyesClosed: true, facePresent: true });
    expect(r.state.phase).toBe('PASS');
    expect(r.state.phaseElapsedMs).toBe(2000);
    expect(r.state.faceLostMs).toBe(0);

    // Lose face for > 1000 ms: counts as STRIKE
    r = stepDontLook(r.state, { dtMs: DONT_LOOK_FACE_LOSS_GRACE_MS + 50, nowMs: 6350, eyesClosed: false, facePresent: false });
    expect(r.state.phase).toBe('STRIKE');
    expect(r.justStruck).toBe(true);
  });
});
