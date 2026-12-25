import {
  BREATH_BPM_RANGE,
  PULSE_BPM_RANGE,
  capTraceSamples,
  clampConfidence,
  sanitizeFiniteNumber,
  type BiometricFrame,
  type SensorMode,
} from '../shared/contracts';

export const EYE_EXPIRY_MS = 500;
export const BREATH_EXPIRY_MS = 6_000;
export const PULSE_EXPIRY_MS = 10_000;

export interface RawPoint2d {
  x?: number | null;
  y?: number | null;
}

export interface RawMeasurement {
  value?: number | null;
  stable?: boolean | null;
}

export interface RawMeasurementWithConfidence extends RawMeasurement {
  confidence?: number | null;
}

export interface RawDetectionStatus {
  detected?: boolean | null;
  stable?: boolean | null;
}

export interface RawLandmarks {
  value?: RawPoint2d[] | null;
  stable?: boolean | null;
}

export interface RawDecodedMetrics {
  cardio?: {
    pulseRate?: RawMeasurementWithConfidence[] | null;
    arterialPressureTrace?: RawMeasurementWithConfidence[] | null;
  } | null;
  breathing?: {
    rate?: RawMeasurementWithConfidence[] | null;
    upperTrace?: RawMeasurement[] | null;
  } | null;
  face?: {
    talking?: RawDetectionStatus[] | null;
    blinking?: RawDetectionStatus[] | null;
    landmarks?: RawLandmarks[] | null;
    expression?: Array<{
      scores?: Array<{ type?: number | string | null; confidence?: number | null }> | null;
    }> | null;
  } | null;
}

const LEFT_EYE = [33, 160, 158, 133, 153, 144] as const;
const RIGHT_EYE = [362, 385, 387, 263, 373, 380] as const;

function pointDist(a: RawPoint2d | undefined, b: RawPoint2d | undefined): number | null {
  if (!a || !b) return null;
  const ax = a.x;
  const ay = a.y;
  const bx = b.x;
  const by = b.y;
  if (
    typeof ax !== 'number' ||
    typeof ay !== 'number' ||
    typeof bx !== 'number' ||
    typeof by !== 'number' ||
    !Number.isFinite(ax) ||
    !Number.isFinite(ay) ||
    !Number.isFinite(bx) ||
    !Number.isFinite(by)
  ) {
    return null;
  }
  return Math.hypot(ax - bx, ay - by);
}

function singleEyeEar(
  points: readonly RawPoint2d[],
  indices: readonly [number, number, number, number, number, number],
): number | null {
  const [i1, i2, i3, i4, i5, i6] = indices;
  const horiz = pointDist(points[i1], points[i4]);
  const v1 = pointDist(points[i2], points[i6]);
  const v2 = pointDist(points[i3], points[i5]);
  if (horiz === null || v1 === null || v2 === null || horiz <= 1e-6) {
    return null;
  }
  const ear = (v1 + v2) / (2 * horiz);
  return Number.isFinite(ear) && ear >= 0 && ear <= 1.5 ? ear : null;
}

export function computeEarFromLandmarks(points: readonly RawPoint2d[] | null | undefined): number | null {
  if (!points || points.length <= 387) return null;
  const left = singleEyeEar(points, LEFT_EYE);
  const right = singleEyeEar(points, RIGHT_EYE);
  if (left !== null && right !== null) return (left + right) / 2;
  return left ?? right;
}

export interface AdapterState {
  seq: number;
  ppgRing: number[];
  breathRing: number[];
  breathTraceMs: number | null;
  lastPulseBpm: number | null;
  lastPulseConf: number;
  lastPulseStable: boolean;
  lastPulseMs: number | null;
  lastBreathBpm: number | null;
  lastBreathConf: number;
  lastBreathStable: boolean;
  lastBreathMs: number | null;
  lastTalking: boolean;
  lastTalkingMs: number | null;
  lastBlinking: boolean;
  lastBlinkingMs: number | null;
  lastEarScore: number | null;
  lastEarMs: number | null;
  lastFaceMs: number | null;
  opticalCode: number;
  opticalHint: string;
}

export function createAdapterState(): AdapterState {
  return {
    seq: 0,
    ppgRing: [],
    breathRing: [],
    breathTraceMs: null,
    lastPulseBpm: null,
    lastPulseConf: 0,
    lastPulseStable: false,
    lastPulseMs: null,
    lastBreathBpm: null,
    lastBreathConf: 0,
    lastBreathStable: false,
    lastBreathMs: null,
    lastTalking: false,
    lastTalkingMs: null,
    lastBlinking: false,
    lastBlinkingMs: null,
    lastEarScore: null,
    lastEarMs: null,
    lastFaceMs: null,
    opticalCode: 0,
    opticalHint: '',
  };
}

function appendTraceValues(ring: number[], items: readonly RawMeasurement[] | null | undefined): number[] {
  if (!items || items.length === 0) return capTraceSamples(ring);
  const next = [...ring];
  for (const item of items) {
    if (typeof item.value === 'number' && Number.isFinite(item.value)) {
      next.push(item.value);
    }
  }
  return capTraceSamples(next);
}

function isFresh(lastMs: number | null, monoMs: number, windowMs: number): boolean {
  return lastMs !== null && monoMs >= lastMs && monoMs - lastMs <= windowMs;
}

export function derivePreliminarySensorMode(pulseBpm: number | null, breathBpm: number | null, breathConf: number): SensorMode {
  if (pulseBpm === null) return 'WARMING_UP';
  if (breathBpm !== null && breathConf >= 45) return 'FULL_TELEMETRY';
  return 'WARMING_UP';
}

export function adaptDecodedMetrics(
  state: AdapterState,
  decoded: RawDecodedMetrics | null | undefined,
  monoMs: number,
): BiometricFrame {
  state.seq += 1;

  const pulseList = decoded?.cardio?.pulseRate;
  if (pulseList && pulseList.length > 0) {
    const latest = pulseList[pulseList.length - 1];
    const cleanVal = sanitizeFiniteNumber(latest?.value, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max);
    state.lastPulseBpm = cleanVal;
    state.lastPulseConf = cleanVal === null ? 0 : clampConfidence(latest?.confidence);
    state.lastPulseStable = cleanVal !== null && Boolean(latest?.stable);
    state.lastPulseMs = cleanVal === null ? null : monoMs;
  }

  state.ppgRing = appendTraceValues(state.ppgRing, decoded?.cardio?.arterialPressureTrace);

  const breathList = decoded?.breathing?.rate;
  if (breathList && breathList.length > 0) {
    const latest = breathList[breathList.length - 1];
    const cleanVal = sanitizeFiniteNumber(latest?.value, BREATH_BPM_RANGE.min, BREATH_BPM_RANGE.max);
    state.lastBreathBpm = cleanVal;
    state.lastBreathConf = cleanVal === null ? 0 : clampConfidence(latest?.confidence);
    state.lastBreathStable = cleanVal !== null && Boolean(latest?.stable);
    state.lastBreathMs = cleanVal === null ? null : monoMs;
  }

  const chest = decoded?.breathing?.upperTrace;
  state.breathRing = appendTraceValues(state.breathRing, chest);
  if (chest?.some((sample) => Number.isFinite(sample.value))) state.breathTraceMs = monoMs;

  const talkingList = decoded?.face?.talking;
  if (talkingList && talkingList.length > 0) {
    state.lastTalking = talkingList.some((d) => Boolean(d?.detected));
    state.lastTalkingMs = monoMs;
    state.lastFaceMs = monoMs;
  }

  const blinkingList = decoded?.face?.blinking;
  if (blinkingList && blinkingList.length > 0) {
    state.lastBlinking = blinkingList.some((d) => Boolean(d?.detected));
    state.lastBlinkingMs = monoMs;
    state.lastFaceMs = monoMs;
  }

  const landmarkList = decoded?.face?.landmarks;
  if (landmarkList && landmarkList.length > 0) {
    const latest = landmarkList[landmarkList.length - 1];
    const ear = computeEarFromLandmarks(latest?.value);
    if (ear !== null) {
      state.lastEarScore = ear;
      state.lastEarMs = monoMs;
      state.lastFaceMs = monoMs;
    }
  }

  const pulseFresh = isFresh(state.lastPulseMs, monoMs, PULSE_EXPIRY_MS);
  const breathFresh = isFresh(state.lastBreathMs, monoMs, BREATH_EXPIRY_MS);
  const earFresh = isFresh(state.lastEarMs, monoMs, EYE_EXPIRY_MS);
  const blinkFresh = isFresh(state.lastBlinkingMs, monoMs, EYE_EXPIRY_MS);
  const talkingFresh = isFresh(state.lastTalkingMs, monoMs, EYE_EXPIRY_MS);
  const faceDetected = isFresh(state.lastFaceMs, monoMs, EYE_EXPIRY_MS);

  const pulseBpm = pulseFresh ? state.lastPulseBpm : null;
  const pulseConf = pulseFresh ? state.lastPulseConf : 0;
  const pulseStable = pulseFresh && state.lastPulseStable;
  const breathBpm = breathFresh ? state.lastBreathBpm : null;
  const breathConf = breathFresh ? state.lastBreathConf : 0;
  const breathStable = breathFresh && state.lastBreathStable;
  // A blink stream can continue after the landmark stream stalls. Do not
  // let a cached open eye mask a more recent native detection.
  const useEar = earFresh && (!blinkFresh || state.lastBlinkingMs! - state.lastEarMs! <= 100);
  const earScore = useEar ? state.lastEarScore : null;
  const isBlinking = blinkFresh && state.lastBlinking;
  const isTalking = talkingFresh && state.lastTalking;

  return {
    seq: state.seq,
    monoMs,
    pulseBpm,
    pulseMs: state.lastPulseMs,
    pulseConf,
    pulseStable,
    ppgTrace: [...state.ppgRing],
    breathBpm,
    breathConf,
    breathStable,
    breathTrace: [...state.breathRing],
    breathTraceMs: state.breathTraceMs,
    talkingMs: state.lastTalkingMs,
    eyeMs: useEar ? state.lastEarMs : state.lastBlinkingMs,
    isTalking,
    isBlinking,
    earScore,
    faceDetected,
    opticalCode: state.opticalCode,
    opticalHint: state.opticalHint,
    sensorMode: derivePreliminarySensorMode(pulseBpm, breathBpm, breathConf),
  };
}
