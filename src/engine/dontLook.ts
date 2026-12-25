import type { DifficultyId } from './difficulty';

export type DontLookPhase = 'IDLE' | 'WARN' | 'PASS' | 'CLEAR' | 'STRIKE';

export const DONT_LOOK_WARN_MS = 2500;
export const DONT_LOOK_EYES_OPEN_STRIKE_MS = 180;
export const DONT_LOOK_FACE_LOSS_GRACE_MS = 1000;
export const DONT_LOOK_RESULT_DISPLAY_MS = 2400;
export const DONT_LOOK_COOLDOWN_MS = 38_000;

export const DONT_LOOK_PASS_MS: Record<DifficultyId, number> = {
  casual: 3000,
  tryhard: 3000,
  no_mercy: 4000,
  skill_issue: 5000,
  touch_grass: 6000,
};

export interface DontLookState {
  readonly phase: DontLookPhase;
  readonly startedAtMs: number;
  readonly phaseElapsedMs: number;
  readonly passDurationMs: number;
  readonly eyesOpenMs: number;
  readonly faceLostMs: number;
  readonly progress: number;
  readonly lastFinishedAtMs: number;
  readonly clears: number;
  readonly strikes: number;
  readonly triggeredCount: number;
}

export interface DontLookStepInput {
  readonly dtMs: number;
  readonly nowMs: number;
  readonly eyesClosed: boolean;
  readonly facePresent: boolean;
}

export interface DontLookStepResult {
  readonly state: DontLookState;
  readonly justCleared: boolean;
  readonly justStruck: boolean;
}

export function createDontLookState(): DontLookState {
  return {
    phase: 'IDLE',
    startedAtMs: -Infinity,
    phaseElapsedMs: 0,
    passDurationMs: DONT_LOOK_PASS_MS.tryhard,
    eyesOpenMs: 0,
    faceLostMs: 0,
    progress: 0,
    lastFinishedAtMs: -Infinity,
    clears: 0,
    strikes: 0,
    triggeredCount: 0,
  };
}

export function triggerDontLook(prev: DontLookState, nowMs: number, difficulty: DifficultyId): DontLookState {
  return {
    ...prev,
    phase: 'WARN',
    startedAtMs: nowMs,
    phaseElapsedMs: 0,
    passDurationMs: DONT_LOOK_PASS_MS[difficulty],
    eyesOpenMs: 0,
    faceLostMs: 0,
    progress: 0,
    triggeredCount: prev.triggeredCount + 1,
  };
}

export function stepDontLook(state: DontLookState, input: DontLookStepInput): DontLookStepResult {
  const dtMs = Math.max(0, Number.isFinite(input.dtMs) ? input.dtMs : 0);
  if (state.phase === 'IDLE') {
    return { state, justCleared: false, justStruck: false };
  }

  if (state.phase === 'CLEAR' || state.phase === 'STRIKE') {
    const elapsed = state.phaseElapsedMs + dtMs;
    if (elapsed >= DONT_LOOK_RESULT_DISPLAY_MS) {
      return {
        state: { ...state, phase: 'IDLE', phaseElapsedMs: 0, progress: 0, eyesOpenMs: 0, faceLostMs: 0 },
        justCleared: false,
        justStruck: false,
      };
    }
    return { state: { ...state, phaseElapsedMs: elapsed }, justCleared: false, justStruck: false };
  }

  if (state.phase === 'WARN') {
    const elapsed = state.phaseElapsedMs + dtMs;
    if (elapsed >= DONT_LOOK_WARN_MS) {
      const carry = elapsed - DONT_LOOK_WARN_MS;
      const enteringPass: DontLookState = {
        ...state,
        phase: 'PASS',
        phaseElapsedMs: 0,
        eyesOpenMs: 0,
        faceLostMs: 0,
        progress: 0,
      };
      return carry > 0 ? stepDontLook(enteringPass, { ...input, dtMs: carry }) : {
        state: enteringPass,
        justCleared: false,
        justStruck: false,
      };
    }
    return {
      state: { ...state, phaseElapsedMs: elapsed, progress: Math.min(1, elapsed / DONT_LOOK_WARN_MS) },
      justCleared: false,
      justStruck: false,
    };
  }

  // PASS phase: player must keep eyes closed; face loss pauses pass timer up to 1s before striking
  if (!input.facePresent) {
    const faceLostMs = state.faceLostMs + dtMs;
    if (faceLostMs > DONT_LOOK_FACE_LOSS_GRACE_MS) {
      return {
        state: {
          ...state,
          phase: 'STRIKE',
          phaseElapsedMs: 0,
          faceLostMs,
          lastFinishedAtMs: input.nowMs,
          strikes: state.strikes + 1,
        },
        justCleared: false,
        justStruck: true,
      };
    }
    return {
      state: { ...state, faceLostMs },
      justCleared: false,
      justStruck: false,
    };
  }

  // Face present: reset faceLostMs
  if (!input.eyesClosed) {
    const eyesOpenMs = state.eyesOpenMs + dtMs;
    if (eyesOpenMs > DONT_LOOK_EYES_OPEN_STRIKE_MS) {
      return {
        state: {
          ...state,
          phase: 'STRIKE',
          phaseElapsedMs: 0,
          eyesOpenMs,
          faceLostMs: 0,
          lastFinishedAtMs: input.nowMs,
          strikes: state.strikes + 1,
        },
        justCleared: false,
        justStruck: true,
      };
    }
    return {
      state: { ...state, eyesOpenMs, faceLostMs: 0 },
      justCleared: false,
      justStruck: false,
    };
  }

  // Eyes closed & face present: advance pass timer and reset eyesOpenMs
  const passElapsed = state.phaseElapsedMs + dtMs;
  if (passElapsed >= state.passDurationMs) {
    return {
      state: {
        ...state,
        phase: 'CLEAR',
        phaseElapsedMs: 0,
        eyesOpenMs: 0,
        faceLostMs: 0,
        progress: 1,
        lastFinishedAtMs: input.nowMs,
        clears: state.clears + 1,
      },
      justCleared: true,
      justStruck: false,
    };
  }

  return {
    state: {
      ...state,
      phaseElapsedMs: passElapsed,
      eyesOpenMs: 0,
      faceLostMs: 0,
      progress: Math.min(1, passElapsed / state.passDurationMs),
    },
    justCleared: false,
    justStruck: false,
  };
}
