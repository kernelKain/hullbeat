import { computeComposureGrade } from '../engine/biometricGameplay';
import { centerY, type Point } from '../engine/predatorAi';
import {
  capTraceSamples, type DiveBioSample, type DiveEvent, type DiveEventType, type DiveOutcome,
  type DiveSessionLog, type DiveTrackPoint, type SensorMode, type SilentRunningGrade,
} from '../shared/contracts';
import type { ConsoleFrame } from './fixtureDive';

const SAMPLE_MS = 500;
const MAX_POINTS = 900;
const MAX_EVENTS = 1024;
const CLOSE_CALL_MS = 5000;

type RecorderFrame = ConsoleFrame & { dive: { restingBpm?: number | null } };

function rounded(value: number): number {
  return Number(value.toFixed(2));
}

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function breathDeviation(trace: readonly number[]): number | null {
  const samples = capTraceSamples(trace);
  let mean = 0;
  let squares = 0;
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1e6, Math.min(1e6, sample));
    const delta = value - mean;
    mean += delta / (i + 1);
    squares += delta * (value - mean);
  }
  return samples.length ? rounded(Math.sqrt(Math.max(0, squares / samples.length))) : null;
}

export function computeSilentRunningGrade(outcome: DiveOutcome, peakDeltaBpm: number, closeCalls: number): SilentRunningGrade {
  if (outcome === 'HULL_BREACH' || outcome === 'O2_DEPLETED') return 'BREACH';
  if (outcome === 'EXTRACTED') {
    if (peakDeltaBpm <= 10 && closeCalls === 0) return 'S';
    if (peakDeltaBpm <= 18 && closeCalls <= 2) return 'A';
    if (peakDeltaBpm <= 28) return 'B';
  }
  return 'C';
}

export class DiveRecorder {
  private readonly track: DiveTrackPoint[] = [];
  private readonly bioSeries: DiveBioSample[] = [];
  private readonly events: DiveEvent[] = [];
  private elapsedMs = 0;
  private sectorReached: DiveSessionLog['sectorReached'] = 1;
  private levelId: DiveSessionLog['levelId'];
  private difficulty: DiveSessionLog['difficulty'];
  private assisted = false;
  private restingBpm: number | null = null;
  private peakDeltaBpm = 0;
  private sampleInterval = -1;
  private previousPing = 0;
  private previousEcho: ConsoleFrame['dive']['echo'] = null;
  private previousMode: SensorMode = 'IDLE';
  private previousCheckpoint: string | null = null;
  private readonly silentGateIds = new Set<string>();
  private readonly solvedGates = new Set<string>();
  private readonly gateSignals = { EYES: 0, VOICE: 0, BREATH: 0, PULSE: 0 };
  private lastCloseCall = -Infinity;
  private closeCalls = 0;
  private breached = false;
  private achievements = { calmSeconds: 0, silentGates: 0, voiceCaches: 0, deepEchoPings: 0, deadSilentUses: 0 };

  constructor(private readonly startedAtIso = new Date().toISOString(), assisted = false) {
    this.assisted = assisted;
  }

  record({ dive, frame, deltaBpm }: RecorderFrame): void {
    const { elapsedMs, sector, predator, player, ringR, pingUntilMs, echo, outcome, status } = dive;
    if (!finite(elapsedMs) || elapsedMs < this.elapsedMs) return;
    this.levelId = dive.levelId;
    this.difficulty = dive.difficulty;
    if (dive.assisted) this.assisted = true;
    this.elapsedMs = elapsedMs;
    if (sector > this.sectorReached) this.sectorReached = sector;
    const { pulseBpm, sensorMode } = frame;
    // On current console frames the locked baseline is conveyed by pulse minus the normalizer's delta.
    const resting = dive.restingBpm ?? (finite(pulseBpm) && finite(deltaBpm) ? pulseBpm - deltaBpm : null);
    if (finite(resting)) this.restingBpm = resting;
    if (finite(deltaBpm)) this.peakDeltaBpm = Math.max(this.peakDeltaBpm, deltaBpm);
    if (status === 'SENSOR_STALE' || status === 'SENSOR_ERROR') return;
    this.achievements = {
      calmSeconds: rounded(Math.min(elapsedMs, dive.calmMs) / 1000),
      silentGates: dive.listeningGates.filter((gate) => gate.unlocked && !gate.alarmTriggered).length,
      voiceCaches: dive.resonanceCaches.filter((cache) => cache.unlocked).length,
      deepEchoPings: dive.deepEchoPings,
      deadSilentUses: dive.deadSilentUses,
    };

    const t = rounded(elapsedMs / 1000);
    const predatorDist = Math.hypot(player.x - predator.x, player.y - predator.y);
    const interval = Math.floor(elapsedMs / SAMPLE_MS);
    if (interval > this.sampleInterval && this.track.length < MAX_POINTS
        && finite(player.x) && finite(player.y) && finite(ringR) && finite(predatorDist)) {
      this.sampleInterval = interval;
      this.track.push({ t, x: rounded(player.x), y: rounded(player.y),
        ...(finite(player.z) ? { z: rounded(player.z) } : {}), ringR: rounded(ringR), predatorDist: rounded(predatorDist) });
      this.bioSeries.push({ t, bpm: finite(pulseBpm) ? rounded(pulseBpm) : null, breathStd: breathDeviation(frame.breathTrace), mode: sensorMode });
    }
    if (pingUntilMs > this.previousPing) this.event('PING', t, player);
    if (echo && echo !== this.previousEcho) this.event('DECOY_WHISPER', t, echo);
    if (sensorMode === 'PULSE_ACOUSTIC_DEGRADED' && sensorMode !== this.previousMode) this.event('DEGRADED', t, player);
    if (dive.checkpoint && dive.checkpoint.id !== this.previousCheckpoint) {
      this.event('CHECKPOINT', t, dive.checkpoint.player);
      this.previousCheckpoint = dive.checkpoint.id;
    }
    for (const gate of dive.listeningGates) {
      if (gate.unlocked && gate.bioLock.open && !this.solvedGates.has(gate.id)) {
        this.solvedGates.add(gate.id);
        for (const signal of gate.bioLock.steps) this.gateSignals[signal]++;
      }
      if (!gate.unlocked || gate.alarmTriggered || this.silentGateIds.has(gate.id)) continue;
      this.event('SILENT_GATE', t, { x: gate.x, y: gate.apertureY });
      this.silentGateIds.add(gate.id);
    }
    if (predatorDist < 95 && elapsedMs - this.lastCloseCall >= CLOSE_CALL_MS) {
      this.lastCloseCall = elapsedMs;
      this.closeCalls += 1;
      this.event('CLOSE_CALL', t, player);
    }
    if (!this.breached && (outcome === 'HULL_BREACH' || outcome === 'O2_DEPLETED')) {
      this.breached = true;
      this.event('BREACH', t, player);
    }
    this.previousPing = pingUntilMs;
    this.previousEcho = echo;
    this.previousMode = sensorMode;
  }

  private event(type: DiveEventType, t: number, { x, y }: Point) {
    if (!finite(x) || !finite(y) || this.events.length >= (type === 'BREACH' ? MAX_EVENTS : MAX_EVENTS - 1)) return;
    this.events.push({ type, t, x: rounded(x), y: rounded(y) });
  }

  finalize(outcome: DiveOutcome): DiveSessionLog {
    const durationSec = rounded(this.elapsedMs / 1000);
    const grade = computeComposureGrade({
      calmSeconds: this.achievements.calmSeconds, totalSeconds: durationSec, gateSilentUnlocks: this.achievements.silentGates,
      breached: outcome === 'HULL_BREACH' || outcome === 'O2_DEPLETED',
    });
    return {
      schemaVersion: '1.0',
      gateSignals: { ...this.gateSignals },
      ...(this.levelId ? { levelId: this.levelId } : {}),
      ...(this.difficulty ? { difficulty: this.difficulty } : {}),
      ...(this.assisted ? { assisted: true } : {}),
      startedAtIso: this.startedAtIso,
      durationSec,
      restingBpm: this.restingBpm === null ? null : rounded(this.restingBpm),
      peakDeltaBpm: rounded(this.peakDeltaBpm),
      outcome,
      silentRunningGrade: computeSilentRunningGrade(outcome, this.peakDeltaBpm, this.closeCalls),
      sectorReached: this.sectorReached,
      track: [...this.track],
      bioSeries: [...this.bioSeries],
      events: [...this.events],
      composure: { grade, ...this.achievements },
    };
  }
}

export function createSampleDiveLog(): DiveSessionLog {
  const durationSec = 138;
  const track: DiveTrackPoint[] = [];
  const bioSeries: DiveBioSample[] = [];
  const pulse = (t: number, at: number, width: number) => Math.exp(-(((t - at) / width) ** 2));
  for (let i = 0; i <= durationSec * 2; i += 1) {
    const t = i / 2;
    const x = t / durationSec * 3000;
    const y = centerY(x) + 13 * Math.sin(t / 10) - 28 * pulse(t, 82, 8);
    const encounter = pulse(t, 82, 4.8);
    const breathStd = 0.2 + 0.15 * Math.sin(t * 0.22) ** 2 + encounter * 0.39;
    const bpm = t === 82 ? 80.2 : 66 + 2.4 * Math.sin(t / 9) ** 2 + encounter * 11.8 + 4 * pulse(t, 112, 5);
    const degraded = t >= 102 && t < 113;
    track.push({
      t, x: rounded(x), y: rounded(y), z: rounded(9 * Math.sin(t * 0.11) - 3 * Math.sin(t * 0.38)),
      ringR: rounded(36 + (bpm - 66) * 3 + breathStd * 30 + pulse(t, 63, 1.7) * 152),
      predatorDist: rounded(170 + 145 * Math.cos(t / 12) ** 2 - encounter * 114),
    });
    bioSeries.push({
      t, bpm: rounded(bpm), breathStd: degraded ? null : rounded(breathStd),
      mode: degraded ? 'PULSE_ACOUSTIC_DEGRADED' : 'FULL_TELEMETRY',
    });
  }
  const eventSpecs: [number, DiveEventType][] = [[28, 'PING'], [63, 'DECOY_WHISPER'], [82, 'CLOSE_CALL'], [102, 'DEGRADED'], [121, 'PING']];
  const events = eventSpecs.flatMap(([t, type]): DiveEvent[] => {
    const point = track[t * 2];
    return point ? [{ t, type, x: point.x, y: point.y }] : [];
  });
  return {
    schemaVersion: '1.0', startedAtIso: '2026-12-23T01:26:40.000Z', durationSec, restingBpm: 66,
    peakDeltaBpm: 14.2, outcome: 'EXTRACTED', silentRunningGrade: 'A', sectorReached: 3, track, bioSeries, events,
    composure: { grade: 'A', calmSeconds: 81, silentGates: 2, voiceCaches: 1, deepEchoPings: 1, deadSilentUses: 1 },
  };
}
