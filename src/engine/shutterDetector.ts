import { sanitizeFiniteNumber, type BiometricFrame, type ShutterState } from '../shared/contracts';

const EAR_CLOSE_THRESHOLD = 0.19;
const EAR_OPEN_THRESHOLD = 0.22;
const MAX_EYE_SAMPLE_GAP_MS = 200;
const SHORT_BLINK_MS = 300;
const HOLD_MS = 500;
const DOUBLE_BLINK_MS = 600;
const ACTIVE_MS = 4_000;
const COOLDOWN_MS = 6_000;

type ShutterInput = Pick<BiometricFrame, 'monoMs' | 'earScore'> & {
  isBlinking: boolean | null;
  spacePressed?: boolean;
};

interface ShutterSample {
  monoMs: number;
  state: ShutterState;
  fired: boolean;
  active: boolean;
  cooldownRemainingMs: number;
}

export class ShutterDetector {
  private lastMs = -Infinity;
  private firedAt = -Infinity;
  private closedSince: number | null = null;
  private firstBlinkAt: number | null = null;
  private needsRelease = false;

  update(input: ShutterInput): ShutterSample | null {
    const now = input.monoMs;
    if (!Number.isFinite(now) || now < 0 || now <= this.lastMs) return null;
    if (now - this.lastMs > MAX_EYE_SAMPLE_GAP_MS) this.closedSince = null;
    this.lastMs = now;
    if (this.firstBlinkAt !== null && now - this.firstBlinkAt > DOUBLE_BLINK_MS) {
      this.firstBlinkAt = null;
    }

    const ear = sanitizeFiniteNumber(input.earScore, 0, 1.5);
    const closed = ear === null
      ? input.isBlinking
      : ear <= (this.closedSince === null ? EAR_CLOSE_THRESHOLD : EAR_OPEN_THRESHOLD);
    const coolingDown = now - this.firedAt < COOLDOWN_MS;
    let state: ShutterState = coolingDown ? 'COOLDOWN' : 'EYES_OPEN';
    let fired = !coolingDown && input.spacePressed === true;

    if (closed === null) {
      this.closedSince = null;
    } else if (!closed) {
      if (!coolingDown && !this.needsRelease && this.closedSince !== null
          && now - this.closedSince < SHORT_BLINK_MS) {
        this.firstBlinkAt = this.closedSince;
      }
      this.closedSince = null;
      if (ear === null || ear > EAR_OPEN_THRESHOLD) this.needsRelease = false;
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
      cooldownRemainingMs: Math.max(0, this.firedAt + COOLDOWN_MS - now),
    };
  }
}
