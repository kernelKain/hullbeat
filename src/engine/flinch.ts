export const FLINCH_ENABLED = false;
export const FLINCH_WINDOW_MS = 3000;
export const FLINCH_EXPRESSION_DELTA = 25; // 0-100 scale
export const FLINCH_PULSE_DELTA_BPM = 4;

export interface FlinchSample {
  readonly nowMs: number;
  readonly fear: number | null;
  readonly surprise: number | null;
  readonly pulseBpm: number | null;
}

export interface FlinchWindow {
  readonly scareAtMs: number;
  readonly untilMs: number;
  readonly baseFear: number | null;
  readonly baseSurprise: number | null;
  readonly basePulseBpm: number | null;
  readonly counted: boolean;
}

export interface FlinchState {
  readonly enabled: boolean;
  readonly count: number;
  readonly lastFlinchMs: number;
  readonly lastReason: 'FEAR' | 'SURPRISE' | 'PULSE' | null;
  readonly window: FlinchWindow | null;
}

export function createFlinchState(enabled: boolean = FLINCH_ENABLED): FlinchState {
  return {
    enabled,
    count: 0,
    lastFlinchMs: -Infinity,
    lastReason: null,
    window: null,
  };
}

export function openFlinchWindow(state: FlinchState, sample: FlinchSample): FlinchState {
  if (!state.enabled || !Number.isFinite(sample.nowMs)) return state;
  return {
    ...state,
    window: {
      scareAtMs: sample.nowMs,
      untilMs: sample.nowMs + FLINCH_WINDOW_MS,
      baseFear: sample.fear,
      baseSurprise: sample.surprise,
      basePulseBpm: sample.pulseBpm,
      counted: false,
    },
  };
}

export function stepFlinch(state: FlinchState, sample: FlinchSample): { state: FlinchState; flinched: boolean } {
  if (!state.enabled || !state.window || !Number.isFinite(sample.nowMs)) {
    return { state, flinched: false };
  }
  const w = state.window;
  if (sample.nowMs > w.untilMs) {
    return { state: { ...state, window: null }, flinched: false };
  }
  if (w.counted) return { state, flinched: false };

  const fearRise = sample.fear !== null && w.baseFear !== null ? sample.fear - w.baseFear : 0;
  const surpriseRise = sample.surprise !== null && w.baseSurprise !== null ? sample.surprise - w.baseSurprise : 0;
  const pulseRise = sample.pulseBpm !== null && w.basePulseBpm !== null ? sample.pulseBpm - w.basePulseBpm : 0;

  let reason: FlinchState['lastReason'] = null;
  if (fearRise >= FLINCH_EXPRESSION_DELTA) reason = 'FEAR';
  else if (surpriseRise >= FLINCH_EXPRESSION_DELTA) reason = 'SURPRISE';
  else if (pulseRise >= FLINCH_PULSE_DELTA_BPM) reason = 'PULSE';

  if (!reason) return { state, flinched: false };

  return {
    flinched: true,
    state: {
      ...state,
      count: state.count + 1,
      lastFlinchMs: sample.nowMs,
      lastReason: reason,
      window: { ...w, counted: true },
    },
  };
}
