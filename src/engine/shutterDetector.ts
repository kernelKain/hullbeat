import { sanitizeFiniteNumber, type BiometricFrame, type ShutterState } from '../shared/contracts';

export interface EarThresholds {
  readonly close: number;
  readonly open: number;
}

export const DEFAULT_EAR_THRESHOLDS: Readonly<EarThresholds> = Object.freeze({ close: 0.19, open: 0.22 });
const EAR_CLAMP_MIN = 0.12;
const EAR_CLAMP_MAX = 0.26;
const MAX_EYE_SAMPLE_GAP_MS = 200;
const SHORT_BLINK_MS = 300;
const HOLD_MS = 500;
const DOUBLE_BLINK_MS = 600;
const ACTIVE_MS = 4_000;
const COOLDOWN_MS = 6_000;

function clampEar(value: number): number {
  return Number(Math.max(EAR_CLAMP_MIN, Math.min(EAR_CLAMP_MAX, value)).toFixed(4));
}

export function calibrateEarThresholds(openSamples: readonly number[]): EarThresholds | null {
  const clean = openSamples
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.12 && v <= 1.0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  const openMedian = clean.length % 2 === 1 ? clean[mid]! : (clean[mid - 1]! + clean[mid]!) / 2;
  const close = clampEar(openMedian * 0.68);
  const open = clampEar(openMedian * 0.80);
  return { close, open: Math.max(close, open) };
}

type ShutterInput = Pick<BiometricFrame, 'monoMs' | 'earScore'> & {
  isBlinking: boolean | null;
  spacePressed?: boolean;
};

export interface ShutterSample {
  monoMs: number;
  state: ShutterState;
  fired: boolean;
  active: boolean;
  eyesClosed: boolean | null;
  cooldownRemainingMs: number;
}

export class ShutterDetector {
  private readonly closeThreshold: number;
  private readonly openThreshold: number;
  private lastMs = -Infinity;
  private firedAt = -Infinity;
  private closedSince: number | null = null;
  private releaseAt: number | null = null;
  private lastHoldMs: number | undefined;
  private firstBlinkAt: number | null = null;
  private needsRelease = false;

  constructor(thresholds?: EarThresholds | null) {
    this.closeThreshold = thresholds?.close ?? DEFAULT_EAR_THRESHOLDS.close;
    this.openThreshold = thresholds?.open ?? DEFAULT_EAR_THRESHOLDS.open;
  }

  get lastEyeHoldMs() { return this.lastHoldMs; }

  update(input: ShutterInput): ShutterSample | null {
    const now = input.monoMs;
    if (!Number.isFinite(now) || now < 0 || now <= this.lastMs) return null;
    const gap = now - this.lastMs;
    if (gap > MAX_EYE_SAMPLE_GAP_MS) this.closedSince = null;
    this.lastMs = now;
    if (this.firstBlinkAt !== null && now - this.firstBlinkAt > DOUBLE_BLINK_MS) {
      this.firstBlinkAt = null;
    }

    const ear = sanitizeFiniteNumber(input.earScore, 0, 1.5);
    const closed = ear === null
      ? input.isBlinking
      : ear <= (this.closedSince === null ? this.closeThreshold : this.openThreshold);
    const coolingDown = now - this.firedAt < COOLDOWN_MS;
    // At webcam cadence a single bad landmark can split a deliberate hold
    // into a false double blink. Wait one frame, but never fire on the spike.
    if (closed === false && ear !== null && this.closedSince !== null && this.releaseAt === null
        && gap <= 55 && now - this.closedSince >= 120 && !input.spacePressed) {
      this.releaseAt = now;
      return {
        monoMs: now, state: coolingDown ? 'COOLDOWN' : 'SHUTTER_ARMED', fired: false,
        active: now - this.firedAt < ACTIVE_MS, eyesClosed: true,
        cooldownRemainingMs: Math.max(0, this.firedAt + COOLDOWN_MS - now),
      };
    }
    const releasedAt = this.releaseAt ?? now;
    this.releaseAt = null;
    let state: ShutterState = coolingDown ? 'COOLDOWN' : 'EYES_OPEN';
    let fired = !coolingDown && input.spacePressed === true;

    if (closed === null) {
      this.closedSince = null;
    } else if (!closed) {
      if (this.closedSince !== null && releasedAt - this.closedSince >= SHORT_BLINK_MS) {
        this.lastHoldMs = releasedAt - this.closedSince;
      }
      if (!coolingDown && !this.needsRelease && this.closedSince !== null
          && releasedAt - this.closedSince < SHORT_BLINK_MS) {
        this.firstBlinkAt = this.closedSince;
      }
      this.closedSince = null;
      if (ear === null || ear > this.openThreshold) this.needsRelease = false;
    } else if (coolingDown || this.needsRelease) {
      this.needsRelease = true;
      this.closedSince ??= now;
    } else {
      fired ||= this.closedSince === null && this.firstBlinkAt !== null;
      this.closedSince ??= now;
      state = 'SHUTTER_ARMED';
      fired ||= now - this.closedSince >= HOLD_MS;
    }

    if (fired) {
      this.firedAt = now;
      this.firstBlinkAt = null;
      if (closed === true) this.needsRelease = true;
      state = 'PING_FIRED';
    }

    return {
      monoMs: now,
      state,
      fired,
      active: now - this.firedAt < ACTIVE_MS,
      eyesClosed: closed,
      cooldownRemainingMs: Math.max(0, this.firedAt + COOLDOWN_MS - now),
    };
  }
}
