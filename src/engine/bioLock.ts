export type LockSignal = 'EYES' | 'VOICE' | 'BREATH' | 'PULSE';
export type SignalFlags = Readonly<Record<LockSignal, boolean>>;

export const HOLD_MS: Readonly<Record<LockSignal, number>> = {
  EYES: 700,
  VOICE: 500,
  BREATH: 3000,
  PULSE: 2500,
};

export const SIGNAL_DROPOUT_REPLACE_MS = 2000;
export const BIO_LOCK_FAILURE_NOISE_M = 180;

export interface BioLock {
  readonly steps: readonly LockSignal[];
  readonly index: number;
  readonly heldMs: number;
  readonly leftMs: number;
  readonly windowMs: number;
  readonly failures: number;
  readonly open: boolean;
  readonly missingSignalMs: number;
}

export function createBioLock(steps: readonly LockSignal[], windowMs: number): BioLock {
  return {
    steps: [...steps],
    index: 0,
    heldMs: 0,
    leftMs: windowMs,
    windowMs,
    failures: 0,
    open: steps.length === 0,
    missingSignalMs: 0,
  };
}

export function pickSignals(count: number, working: SignalFlags, seed: number): LockSignal[] {
  // Successive gates alternate pairs. Speech precedes pulse, not the chest
  // measurement which talking temporarily interrupts.
  const order: LockSignal[] = seed % 2 === 0
    ? ['VOICE', 'PULSE', 'EYES', 'BREATH']
    : ['EYES', 'BREATH', 'VOICE', 'PULSE'];
  const pool = order.filter(s => s === 'EYES' || s === 'VOICE' || working[s]);
  return Array.from({ length: count }, (_, i) => pool[i % pool.length]!);
}

function fallbackSignal(prev: LockSignal | undefined): LockSignal {
  return prev === 'EYES' ? 'VOICE' : 'EYES';
}

export function stepBioLock(
  lock: BioLock,
  input: { dtMs: number; held: SignalFlags; working?: SignalFlags },
): BioLock {
  const wanted = lock.steps[lock.index];
  if (lock.open || !wanted) return lock;
  const dtMs = Math.max(0, input.dtMs);

  // If a requested pulse or breath signal drops out for 2 s, replace that step with EYES or VOICE.
  if ((wanted === 'BREATH' || wanted === 'PULSE') && input.working && !input.working[wanted]) {
    const missingSignalMs = lock.missingSignalMs + dtMs;
    if (missingSignalMs >= SIGNAL_DROPOUT_REPLACE_MS) {
      const steps = [...lock.steps];
      steps[lock.index] = fallbackSignal(lock.steps[lock.index - 1]);
      if (steps[lock.index + 1] === steps[lock.index]) {
        steps[lock.index + 1] = fallbackSignal(steps[lock.index]);
      }
      return {
        ...lock,
        steps,
        heldMs: 0,
        leftMs: lock.windowMs,
        missingSignalMs: 0,
      };
    }
    return { ...lock, heldMs: 0, missingSignalMs };
  }

  const heldMs = input.held[wanted] ? lock.heldMs + dtMs : 0;
  if (heldMs >= HOLD_MS[wanted]) {
    const index = lock.index + 1;
    return {
      ...lock,
      index,
      heldMs: 0,
      leftMs: lock.windowMs,
      open: index === lock.steps.length,
      missingSignalMs: 0,
    };
  }
  const leftMs = lock.leftMs - dtMs;
  if (leftMs > 0) {
    return { ...lock, heldMs, leftMs, missingSignalMs: 0 };
  }
  return {
    ...lock,
    index: 0,
    heldMs: 0,
    leftMs: lock.windowMs,
    failures: lock.failures + 1,
    missingSignalMs: 0,
  };
}

export function lockSignalPrompt(signal: LockSignal): string {
  switch (signal) {
    case 'EYES': return 'CLOSE EYES (0.7s)';
    case 'VOICE': return 'SPEAK / WHISPER (0.5s)';
    case 'BREATH': return 'STEADY BREATH (3.0s)';
    case 'PULSE': return 'CALM PULSE (2.5s)';
  }
}
