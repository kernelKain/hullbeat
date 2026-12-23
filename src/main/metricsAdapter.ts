import {
  BREATH_BPM_RANGE,
  PULSE_BPM_RANGE,
  capTraceSamples,
  clampConfidence,
  sanitizeFiniteNumber,
  type BiometricFrame,
  type SensorMode,
} from '../shared/contracts';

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
  lastBreathBpm: number | null;
  lastBreathConf: number;
  lastBreathStable: boolean;
  lastTalking: boolean;
  lastBlinking: boolean;
  lastEarScore: number | null;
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
    lastBreathBpm: null,
    lastBreathConf: 0,
    lastBreathStable: false,
    lastTalking: false,
    lastBlinking: false,
    lastEarScore: null,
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

export function derivePreliminarySensorMode(state: AdapterState): SensorMode {
  if (state.lastPulseBpm === null) return 'WARMING_UP';
  if (state.lastBreathBpm !== null && state.lastBreathConf >= 45) return 'FULL_TELEMETRY';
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
    state.lastPulseConf = clampConfidence(latest?.confidence);
    state.lastPulseStable = Boolean(latest?.stable);
  }

  state.ppgRing = appendTraceValues(state.ppgRing, decoded?.cardio?.arterialPressureTrace);

  const breathList = decoded?.breathing?.rate;
  if (breathList && breathList.length > 0) {
    const latest = breathList[breathList.length - 1];
    const cleanVal = sanitizeFiniteNumber(latest?.value, BREATH_BPM_RANGE.min, BREATH_BPM_RANGE.max);
    state.lastBreathBpm = cleanVal;
    state.lastBreathConf = clampConfidence(latest?.confidence);
    state.lastBreathStable = Boolean(latest?.stable);
  }

  const chest = decoded?.breathing?.upperTrace;
  state.breathRing = appendTraceValues(state.breathRing, chest);
  if (chest?.some((sample) => Number.isFinite(sample.value))) state.breathTraceMs = monoMs;

  const talkingList = decoded?.face?.talking;
  if (talkingList && talkingList.length > 0) {
    state.lastTalking = talkingList.some((d) => Boolean(d?.detected));
  }

  const blinkingList = decoded?.face?.blinking;
  if (blinkingList && blinkingList.length > 0) {
    state.lastBlinking = blinkingList.some((d) => Boolean(d?.detected));
  }

  const landmarkList = decoded?.face?.landmarks;
  if (landmarkList && landmarkList.length > 0) {
    const latest = landmarkList[landmarkList.length - 1];
    const ear = computeEarFromLandmarks(latest?.value);
    if (ear !== null) {
      state.lastEarScore = ear;
    }
  }

  return {
    seq: state.seq,
    monoMs,
    pulseBpm: state.lastPulseBpm,
    pulseConf: state.lastPulseConf,
    pulseStable: state.lastPulseStable,
    ppgTrace: [...state.ppgRing],
    breathBpm: state.lastBreathBpm,
    breathConf: state.lastBreathConf,
    breathStable: state.lastBreathStable,
    breathTrace: [...state.breathRing],
    breathTraceMs: state.breathTraceMs,
    isTalking: state.lastTalking,
    isBlinking: state.lastBlinking,
    earScore: state.lastEarScore,
    opticalCode: state.opticalCode,
    opticalHint: state.opticalHint,
    sensorMode: derivePreliminarySensorMode(state),
  };
}
