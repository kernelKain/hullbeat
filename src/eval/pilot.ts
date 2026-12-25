import type { LevelId } from '../engine/campaign';
import { activeRoadAt, canyonBoundsAt, canyonForks } from '../engine/canyonNetwork';
import type { DifficultyId } from '../engine/difficulty';
import type { NormalizedSample } from '../engine/sensorNormalizer';
import { createDive, stepDive, type DiveMove, type DiveState } from '../engine/stealthEngine';
import type { DiveOutcome } from '../shared/contracts';

export type PilotMode = 'none' | 'resting' | 'perfect' | 'human';

export interface PilotOptions {
  level: LevelId;
  difficulty: DifficultyId;
  mode: PilotMode;
  seed: number;
  maxDurationSec?: number;
}

export interface PilotResult {
  level: LevelId;
  difficulty: DifficultyId;
  mode: PilotMode;
  seed: number;
  outcome: DiveOutcome | 'TIMEOUT';
  durationSec: number;
  distanceM: number;
  huntRatio: number;
  gatesOpened: number;
  gatesTotal: number;
  hullRemaining: number;
  oxygenRemaining: number;
}

const STEP_MS = 50;
const TAU = Math.PI * 2;
const HUMAN_DELAY_MS = 400;
const HUMAN_MISS_RATE = 0.1;

function createRng(seed: number) {
  let state = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function steadyBreathTrace(tSec: number): number[] {
  return Array.from({ length: 16 }, (_, i) => {
    const s = tSec - (15 - i) * 0.1;
    return 0.72 * Math.sin(s * (14 / 60) * TAU);
  });
}

function flatBreathTrace(): number[] {
  return Array.from({ length: 16 }, () => 0.02);
}

function raggedBreathTrace(tSec: number): number[] {
  return Array.from({ length: 16 }, (_, i) => {
    const s = tSec - (15 - i) * 0.1;
    return 0.9 * Math.sin(s * 3.1) + 0.5 * Math.cos(s * 7.3);
  });
}

function chooseTargetPoint(dive: DiveState, preferredSide: 'north' | 'south'): { y: number; z: number } {
  const { player, levelId } = dive;
  const lookX = Math.min(dive.lengthM, player.x + 65);
  const bounds = canyonBoundsAt(lookX, levelId);
  let targetY = (bounds.minY + bounds.maxY) / 2;
  let targetZ = 0;

  const forks = canyonForks(levelId);
  const fork = forks.find((f) => lookX >= f.startX && lookX <= f.endX) ?? forks.find((f) => player.x >= f.startX && player.x <= f.endX);
  if (fork) {
    const active = activeRoadAt(player.x, player.y, levelId);
    const side = active ? (active.side === 'NORTH' ? 'north' : 'south') : preferredSide;
    targetY = side === 'north' ? fork.northCenterY(lookX) : fork.southCenterY(lookX);
  }

  const nextGate = dive.listeningGates.find((g) => g.x >= player.x - 28 && g.x <= player.x + 170);
  if (nextGate) {
    targetY = nextGate.apertureY;
    targetZ = nextGate.apertureZ;
  }

  for (const pillar of dive.rockPillars) {
    const dx = pillar.x - player.x;
    if (dx < -14 || dx > 110) continue;
    const dy = targetY - pillar.y;
    const clearanceXY = pillar.radius + 16;
    if (Math.abs(dy) < clearanceXY) {
      const halfHeight = pillar.halfHeight;
      if (halfHeight !== undefined) {
        const obsZ = pillar.z ?? 14;
        targetZ = obsZ > 2 ? Math.max(-12, obsZ - halfHeight - 8) : Math.min(18, obsZ + halfHeight + 8);
      } else {
        const up = pillar.y + clearanceXY + 4;
        const down = pillar.y - clearanceXY - 4;
        targetY = up < bounds.maxY - 14 ? up : down > bounds.minY + 14 ? down : targetY;
      }
    }
  }

  for (const mine of dive.mines) {
    if (mine.triggered) continue;
    const dx = mine.x - player.x;
    if (dx < -34 || dx > 150) continue;
    const dy = targetY - mine.y;
    const dz = targetZ - mine.z;
    if (Math.hypot(dy, dz) < mine.radius + 26) {
      targetZ = mine.z >= 0 ? -14 : 18;
      const push = mine.radius + 26;
      const south = mine.y - push;
      const north = mine.y + push;
      if (Math.abs(targetY - mine.y) < push) {
        targetY = north < bounds.maxY - 18 ? north : south > bounds.minY + 18 ? south : targetY;
      }
    }
  }

  if (dive.oxygen < 65 || dive.hull < dive.maxHull) {
    const beacon = dive.supplyBeacons.find((b) => !b.collected && b.x > player.x && b.x - player.x < 130 && Math.abs(b.y - targetY) < 42);
    if (beacon) targetY = beacon.y;
  }

  const nowBounds = canyonBoundsAt(player.x, levelId);
  let bandMin = Math.max(bounds.minY, nowBounds.minY) + 16;
  let bandMax = Math.min(bounds.maxY, nowBounds.maxY) - 16;
  const island = bounds.island ?? nowBounds.island;
  if (island) {
    const onNorth = (activeRoadAt(player.x, player.y, levelId)?.side ?? (preferredSide === 'north' ? 'NORTH' : 'SOUTH')) === 'NORTH';
    if (onNorth) bandMax = Math.min(bandMax, island.minY - 16);
    else bandMin = Math.max(bandMin, island.maxY + 16);
  }

  const pdx = dive.predator.x - player.x;
  const pdy = dive.predator.y - player.y;
  const pdist = Math.hypot(pdx, pdy);
  const passingGate = Boolean(nextGate && nextGate.x - player.x < 75 && nextGate.x - player.x > -28);
  if (pdist < 135 && (!passingGate || (dive.predator.state === 'HUNT' && pdist < 65))) {
    const roomHigh = bandMax - dive.predator.y;
    const roomLow = dive.predator.y - bandMin;
    targetY = roomHigh >= roomLow
      ? Math.min(bandMax, dive.predator.y + 54)
      : Math.max(bandMin, dive.predator.y - 54);
    targetZ = (dive.predator.z ?? 0) <= 0 ? 18 : -14;
  }
  if (passingGate && nextGate && pdist > 80) {
    targetY = nextGate.apertureY;
    targetZ = nextGate.apertureZ;
  }

  return {
    y: bandMin < bandMax ? Math.max(bandMin, Math.min(bandMax, targetY)) : (nowBounds.minY + nowBounds.maxY) / 2,
    z: Math.max(-14, Math.min(18, targetZ)),
  };
}

export function runPilot(options: PilotOptions): PilotResult {
  const { level, difficulty, mode, seed, maxDurationSec = 240 } = options;
  const rng = createRng(seed * 997 + level * 31 + difficulty.length * 13);
  const preferredSide: 'north' | 'south' = rng() < 0.5 ? 'north' : 'south';
  let dive = createDive(0, level, difficulty);
  let nowMs = 0;
  let huntMs = 0;
  const maxMs = maxDurationSec * 1000;
  let humanDelayLeftMs = 0;
  let humanGateKey = '';
  let humanGateDelayMs = 0;
  let humanGateFailThisStep = false;
  let lastBlackoutId: string | null = null;
  let lastSearchlightState = false;
  let lastSteerY = 0;
  let lastSteerZ = 0;

  while (dive.outcome === null && nowMs < maxMs) {
    nowMs += STEP_MS;
    const tSec = nowMs / 1000;
    const target = chooseTargetPoint(dive, preferredSide);

    let desiredY = target.y;
    let desiredZ = target.z;
    if (mode === 'human') {
      lastSteerY += (desiredY - lastSteerY) * 0.24;
      lastSteerZ += (desiredZ - lastSteerZ) * 0.24;
      desiredY = lastSteerY;
      desiredZ = lastSteerZ;
    }

    const activeGate = dive.listeningGates.find((g) => g.id === dive.activeGateId && !g.unlocked);
    const wantedLockSignal = activeGate ? activeGate.bioLock.steps[activeGate.bioLock.index] : undefined;
    const holdingForGate = Boolean(activeGate && (mode === 'perfect' || mode === 'human'));

    // Human pilot reaction delay and occasional miss on each Bio-Lock step.
    let humanReadyForStep = false;
    if (mode === 'human' && activeGate && wantedLockSignal) {
      const key = `${activeGate.id}:${activeGate.bioLock.index}:${activeGate.bioLock.failures}`;
      if (key !== humanGateKey) {
        humanGateKey = key;
        humanGateDelayMs = HUMAN_DELAY_MS + Math.floor(rng() * 550);
        humanGateFailThisStep = rng() < HUMAN_MISS_RATE;
      }
      if (humanGateDelayMs > 0) {
        humanGateDelayMs -= STEP_MS;
      } else {
        humanReadyForStep = !humanGateFailThisStep;
      }
    } else {
      humanGateKey = '';
    }

    const dy = desiredY - dive.player.y;
    const dz = desiredZ - dive.player.z;
    const predatorDist = Math.hypot(
      dive.player.x - dive.predator.x,
      dive.player.y - dive.predator.y,
      dive.player.z - (dive.predator.z ?? 0),
    );
    const move: DiveMove = {
      x: holdingForGate ? 0 : 1,
      y: Math.abs(dy) > 3 ? Math.max(-1, Math.min(1, dy / 16)) : 0,
      ascend: dz > 2.0,
      dive: dz < -2.0,
    };

    const inSearchlight = dive.predator.searchlight?.contact === 'DETECTED' || dive.predator.searchlight?.contact === 'EVADED';
    const wantDeadSilent = !activeGate && (mode === 'perfect' || mode === 'human')
      && (inSearchlight || (dive.predator.state === 'HUNT' && predatorDist < 120));

    let reactDeadSilent = false;
    if (wantDeadSilent) {
      if (mode === 'perfect') {
        reactDeadSilent = true;
      } else {
        if (!lastSearchlightState) humanDelayLeftMs = HUMAN_DELAY_MS;
        if (humanDelayLeftMs > 0) humanDelayLeftMs -= STEP_MS;
        else reactDeadSilent = rng() >= HUMAN_MISS_RATE;
      }
    }
    lastSearchlightState = wantDeadSilent;

    let eyeShutterFired = false;
    const blackout = dive.blackout;
    if (blackout && blackout.reveal !== 'DEEP_ECHO' && (mode === 'perfect' || mode === 'human')) {
      if (lastBlackoutId !== blackout.zone.id) {
        lastBlackoutId = blackout.zone.id;
        if (mode === 'perfect' || rng() >= HUMAN_MISS_RATE) eyeShutterFired = true;
      }
    } else if (!blackout) {
      lastBlackoutId = null;
    }

    let eyesClosed = (mode === 'perfect' && (dive.dontLook.phase === 'WARN' || dive.dontLook.phase === 'PASS'))
      || (mode === 'human' && (dive.dontLook.phase === 'PASS' || (dive.dontLook.phase === 'WARN' && dive.dontLook.phaseElapsedMs >= 500)));
    let talking = false;
    if (mode === 'perfect' && wantedLockSignal) {
      if (wantedLockSignal === 'EYES') eyesClosed = true;
      if (wantedLockSignal === 'VOICE') talking = true;
    } else if (mode === 'human' && wantedLockSignal && humanReadyForStep) {
      if (wantedLockSignal === 'EYES') eyesClosed = true;
      if (wantedLockSignal === 'VOICE') talking = true;
    }

    const nearbyCache = dive.resonanceCaches.find((c) => !c.unlocked && Math.hypot(c.x - dive.player.x, c.y - dive.player.y) < 110);
    if (!activeGate && nearbyCache && (mode === 'perfect' || (mode === 'human' && rng() >= HUMAN_MISS_RATE))) {
      talking = true;
    }

    const deployFlare = (mode === 'perfect' || mode === 'human')
      && (dive.predator.state === 'HUNT' || predatorDist < 105) && predatorDist < 175 && dive.flareCharges > 0 && dive.flares.length === 0
      && (mode === 'perfect' || rng() >= HUMAN_MISS_RATE);
    const fireTorpedo = (mode === 'perfect' || mode === 'human')
      && (dive.predator.state === 'HUNT' || predatorDist < 115) && predatorDist < 210 && dive.torpedoAmmo > 0 && dive.torpedoCooldownMs <= 0
      && (mode === 'perfect' || rng() >= HUMAN_MISS_RATE);

    let sensor: NormalizedSample;
    let breathBpm: number | null = null;
    let breathTrace: number[] = [];
    let breathFresh = false;
    let faceDetected = true;

    if (mode === 'none') {
      faceDetected = false;
      sensor = {
        monoMs: nowMs,
        sensorMode: 'PULSE_ACOUSTIC_DEGRADED',
        restingBpm: null,
        deltaBpm: null,
        respiratoryLockPaused: false,
        breathPenaltyEnabled: false,
        whisperStarted: false,
      };
    } else if (mode === 'resting') {
      sensor = {
        monoMs: nowMs,
        sensorMode: 'FULL_TELEMETRY',
        restingBpm: 68,
        deltaBpm: 0,
        respiratoryLockPaused: false,
        breathPenaltyEnabled: true,
        whisperStarted: false,
      };
      breathBpm = 14;
      breathTrace = steadyBreathTrace(tSec);
      breathFresh = true;
    } else if (mode === 'perfect') {
      sensor = {
        monoMs: nowMs,
        sensorMode: 'FULL_TELEMETRY',
        restingBpm: 68,
        deltaBpm: 0,
        respiratoryLockPaused: talking,
        breathPenaltyEnabled: !talking,
        whisperStarted: talking,
      };
      breathBpm = 13;
      breathTrace = reactDeadSilent ? flatBreathTrace() : steadyBreathTrace(tSec);
      breathFresh = true;
    } else {
      // Human pilot: natural physiological drift + stress pulse spike when hunted or under tight pressure.
      const hunting = dive.predator.state === 'HUNT';
      const stressBpm = hunting ? 8 + rng() * 6 : (difficulty === 'touch_grass' ? 4 + rng() * 4 : rng() * 4.5);
      const steadyEnough = !hunting && (wantedLockSignal !== 'BREATH' || humanReadyForStep);
      sensor = {
        monoMs: nowMs,
        sensorMode: 'FULL_TELEMETRY',
        restingBpm: 70,
        deltaBpm: stressBpm,
        respiratoryLockPaused: talking,
        breathPenaltyEnabled: !talking,
        whisperStarted: talking,
      };
      breathBpm = steadyEnough ? 14 : 21;
      breathTrace = reactDeadSilent ? flatBreathTrace()
        : steadyEnough ? steadyBreathTrace(tSec) : raggedBreathTrace(tSec);
      breathFresh = true;
    }

    dive = stepDive(dive, {
      nowMs,
      move,
      boost: mode === 'perfect' && !activeGate && dive.predator.state === 'HUNT' && predatorDist < 120 && dive.oxygen > 45,
      fireTorpedo,
      deployFlare,
      sensor,
      breathBpm,
      breathFresh,
      breathTrace,
      opticalHint: '',
      pingFired: eyeShutterFired,
      eyeShutterFired,
      eyesClosed,
      faceDetected,
    });
    if (dive.predator.state === 'HUNT') huntMs += STEP_MS;
  }

  return {
    level,
    difficulty,
    mode,
    seed,
    outcome: dive.outcome ?? 'TIMEOUT',
    durationSec: Number((dive.elapsedMs / 1000).toFixed(2)),
    distanceM: Number(dive.player.x.toFixed(1)),
    huntRatio: dive.elapsedMs > 0 ? Number((huntMs / dive.elapsedMs).toFixed(3)) : 0,
    gatesOpened: dive.listeningGates.filter((g) => g.unlocked).length,
    gatesTotal: dive.listeningGates.length,
    hullRemaining: dive.hull,
    oxygenRemaining: Number(dive.oxygen.toFixed(1)),
  };
}
