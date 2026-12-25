import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnPredator } from '../engine/predatorAi';
import { createDive } from '../engine/stealthEngine';
import { DiveStore } from '../main/diveStore';
import { MAX_EXPORT_JSON_BYTES } from '../shared/contracts';
import { computeSilentRunningGrade, createSampleDiveLog, DiveRecorder } from './diveRecorder';
import type { ConsoleFrame } from './fixtureDive';

function view(elapsedMs: number, dive: Partial<ConsoleFrame['dive']> = {}, deltaBpm: number | null = 4): ConsoleFrame {
  return {
    dive: { ...createDive(), elapsedMs, ...dive },
    frame: {
      seq: 42, monoMs: elapsedMs, pulseBpm: 70, pulseConf: 95, pulseStable: true, ppgTrace: [1111],
      breathBpm: 14, breathConf: 90, breathStable: true, breathTrace: [0, 2], isTalking: false,
      isBlinking: false, earScore: 0.28, opticalCode: 0, opticalHint: '', sensorMode: 'FULL_TELEMETRY',
    },
    deltaBpm, timeMs: elapsedMs, cooldownMs: 0,
  };
}

describe('diveRecorder', () => {
  it('counts only completed signal sequences, including fallback steps but not rams or repeated frames', () => {
    const recorder = new DiveRecorder();
    const [first, second, third] = createDive(0, 1).listeningGates;
    const listeningGates = [
      { ...first!, unlocked: true, bioLock: { ...first!.bioLock, steps: ['VOICE', 'EYES'] as const, index: 2, open: true } },
      { ...second!, unlocked: true, alarmTriggered: true },
      { ...third!, bioLock: { ...third!.bioLock, index: 1 } },
    ];
    for (const t of [1000, 2000]) recorder.record(view(t, { listeningGates }));
    expect(recorder.finalize('ABORTED').gateSignals).toEqual({ EYES: 1, VOICE: 1, BREATH: 0, PULSE: 0 });
  });
  it('records altitude and emits one pin per new checkpoint or silent iris', () => {
    const recorder = new DiveRecorder();
    const start = createDive(0, 1);
    const gate = start.listeningGates[0]!;
    const alarm = start.listeningGates[1]!;
    const player = { x: gate.x, y: gate.apertureY, z: 12.25 };
    const state = {
      ...start, player, lastCheckpointMs: 500, checkpoint: { id: 'check', player, oxygen: 80, hull: 2, torpedoAmmo: 1, flareCharges: 1 },
      listeningGates: [{ ...gate, unlocked: true }, { ...alarm, unlocked: true, alarmTriggered: true }],
    };
    recorder.record(view(500, { ...state, elapsedMs: 500 }));
    recorder.record(view(1000, { ...state, elapsedMs: 1000 }));
    const log = recorder.finalize('ABORTED');
    expect(log.track[0]).toMatchObject({ z: 12.25 });
    expect(log.events.filter(({ type }) => ['CHECKPOINT', 'SILENT_GATE'].includes(type))).toMatchObject([
      { type: 'CHECKPOINT', t: 0.5, x: player.x }, { type: 'SILENT_GATE', t: 0.5, x: gate.x },
    ]);
  });
  it.each([
    ['HULL_BREACH', 0, 0, 'BREACH'], ['O2_DEPLETED', 0, 0, 'BREACH'],
    ['EXTRACTED', 10, 0, 'S'], ['EXTRACTED', 10, 1, 'A'], ['EXTRACTED', 18, 2, 'A'],
    ['EXTRACTED', 18, 3, 'B'], ['EXTRACTED', 28, 0, 'B'], ['EXTRACTED', 28.01, 0, 'C'],
    ['ABORTED', 0, 0, 'C'],
  ] as const)('grades %s with peak %s and %s calls as %s', (outcome, peak, calls, grade) => {
    expect(computeSilentRunningGrade(outcome, peak, calls)).toBe(grade);
  });

  it('downsamples on elapsed dive time and keeps only rounded numeric summaries', () => {
    const recorder = new DiveRecorder('2026-12-23T01:00:00.000Z');
    recorder.record(view(0, { player: { x: 1.002, y: -9.657, z: 0 }, predator: spawnPredator(1) }));
    recorder.record(view(499, { sector: 3 }, 15.123));
    const later = view(500, { sector: 2, player: { x: 10, y: 60, z: 0 } }, null);
    later.frame.breathTrace = [];
    later.frame.pulseBpm = NaN;
    recorder.record(later);
    recorder.record(view(998, {}, NaN));
    const log = recorder.finalize('EXTRACTED');
    expect(log).toMatchObject({ durationSec: 1, sectorReached: 3, restingBpm: 54.88, peakDeltaBpm: 15.12 });
    expect(log.track.map(({ t }) => t)).toEqual([0, 0.5]);
    expect(log.track[0]).toMatchObject({ x: 1, y: -9.66, predatorDist: 503.84 });
    expect(log.bioSeries).toEqual([
      { t: 0, bpm: 70, breathStd: 1, mode: 'FULL_TELEMETRY' },
      { t: 0.5, bpm: null, breathStd: null, mode: 'FULL_TELEMETRY' },
    ]);
    expect(JSON.stringify(log)).not.toMatch(/Trace|monoMs|earScore|ppg/);
  });

  it('caps both series at 900 entries without losing overall duration', () => {
    const recorder = new DiveRecorder();
    for (let ms = 0; ms <= 900_000; ms += 500) recorder.record(view(ms));
    const log = recorder.finalize('ABORTED');
    expect(log.track).toHaveLength(900);
    expect(log.bioSeries).toHaveLength(900);
    expect(log.durationSec).toBe(900);
    expect(Buffer.byteLength(JSON.stringify(log))).toBeLessThan(MAX_EXPORT_JSON_BYTES);
  });

  it('latches event edges and uses the echo location and a five-second close-call cooldown', () => {
    const recorder = new DiveRecorder();
    const echo = { x: 31, y: 23, z: 0, expiresMs: 6100 };
    const predator = { ...createDive().predator, x: 20, y: 9 };
    const first = view(1100, { echo, pingUntilMs: 5100, predator });
    first.frame.sensorMode = 'PULSE_ACOUSTIC_DEGRADED';
    recorder.record(first);
    recorder.record(first);
    const repeat = view(6099, { echo, pingUntilMs: 5100, predator });
    repeat.frame.sensorMode = first.frame.sensorMode;
    recorder.record(repeat);
    recorder.record(view(6100, { predator, pingUntilMs: 10100 }));
    const terminal = view(6150, { predator, outcome: 'O2_DEPLETED', pingUntilMs: 10100 });
    recorder.record(terminal);
    recorder.record(terminal);
    const { events } = recorder.finalize('O2_DEPLETED');
    expect(events.filter(({ type }) => type === 'CLOSE_CALL').map(({ t }) => t)).toEqual([1.1, 6.1]);
    expect(events.filter(({ type }) => type === 'PING')).toHaveLength(2);
    expect(events.filter(({ type }) => type === 'DEGRADED')).toHaveLength(1);
    expect(events.filter(({ type }) => type === 'DECOY_WHISPER')).toEqual([{ type: 'DECOY_WHISPER', x: 31, y: 23, t: 1.1 }]);
    expect(events.filter(({ type }) => type === 'BREACH')).toHaveLength(1);
  });

  it('exports both recorder and deterministic fixture logs through the existing store', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'hullbeat-strip-'));
    try {
      const store = new DiveStore(root);
      const png = `data:image/png;base64,${Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')}`;
      const recorder = new DiveRecorder();
      recorder.record(view(0));
      const start = createDive();
      recorder.record(view(138_000, { sector: 3, calmMs: 81_000, deadSilentUses: 1, deepEchoPings: 2,
        checkpoint: { id: 'export-check', player: { x: 2090, y: 7, z: 0 }, oxygen: 80, hull: 2, torpedoAmmo: 1, flareCharges: 1 },
        listeningGates: start.listeningGates.map((g, i) => ({ ...g, unlocked: true, alarmTriggered: i === 0 })),
        resonanceCaches: start.resonanceCaches.map((c, i) => ({ ...c, unlocked: i === 0 })),
      }));
      const log = recorder.finalize('EXTRACTED');
      expect(log.composure).toEqual({ grade: 'A', calmSeconds: 81, silentGates: 2, voiceCaches: 1, deepEchoPings: 2, deadSilentUses: 1 });
      expect(await store.exportDive(log, png)).toMatchObject({ ok: true, data: { savedCount: 1 } });
      expect(log.events.map(({ type }) => type)).toEqual(expect.arrayContaining(['CHECKPOINT', 'SILENT_GATE']));
      expect(await store.exportDive({ ...log, track: [{ ...log.track[0], z: Infinity }] }, png)).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      expect(await store.exportDive({ ...log, composure: { ...log.composure, silentGates: 4 } }, png)).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      const sample = createSampleDiveLog();
      expect(sample).toEqual(createSampleDiveLog());
      expect(sample).toMatchObject({
        durationSec: 138, outcome: 'EXTRACTED', silentRunningGrade: 'A', restingBpm: 66, peakDeltaBpm: 14.2, sectorReached: 3,
      });
      expect(sample.events.map(({ type }) => type).sort()).toEqual(['CLOSE_CALL', 'DECOY_WHISPER', 'DEGRADED', 'PING', 'PING']);
      expect(sample.track.at(-1)?.x).toBe(3000);
      expect(await store.exportDive(sample, png)).toMatchObject({ ok: true, data: { savedCount: 2 } });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
