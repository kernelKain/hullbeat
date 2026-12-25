import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, DIFFICULTY_IDS } from '../engine/difficulty';
import { createDive } from '../engine/stealthEngine';
import { runPilot } from './pilot';

describe('difficulty and scripted pilot harness (AC-26)', () => {
  it('wires difficulty tuning into createDive for every difficulty', () => {
    for (const id of DIFFICULTY_IDS) {
      const dive = createDive(0, 1, id);
      expect(dive.difficulty).toBe(id);
      expect(dive.hull).toBe(DIFFICULTIES[id].hull);
      expect(dive.maxHull).toBe(DIFFICULTIES[id].hull);
      expect(dive.checkpointRetries).toBe(DIFFICULTIES[id].retries);
    }
  });

  it.each([1, 2, 3] as const)('level %i requires a gesture even with ideal resting vitals', (level) => {
    for (const difficulty of DIFFICULTY_IDS) {
      expect(runPilot({ level, difficulty, mode: 'resting', seed: 0 }).gatesOpened).toBe(0);
      expect(Array.from({ length: 10 }, (_, seed) => seed).some(seed =>
        runPilot({ level, difficulty, mode: 'perfect', seed }).outcome === 'EXTRACTED'), difficulty).toBe(true);
      for (let seed = 0; seed < 20; seed += 1) {
        expect(runPilot({ level, difficulty, mode: 'none', seed }).outcome).not.toBe('EXTRACTED');
      }
    }
  });

  it.each([1, 2, 3] as const)('level %i on Touch Grass is possible for a perfect pilot', (level) => {
    const runs = Array.from({ length: 20 }, (_, seed) => runPilot({ level, difficulty: 'touch_grass', mode: 'perfect', seed }));
    expect(runs.some((run) => run.outcome === 'EXTRACTED')).toBe(true);
  });

  it('keeps human-like pilot under 5% clears on Touch Grass and at least 70% clears on Casual', () => {
    let casualClears = 0;
    let touchGrassClears = 0;
    const total = 60;
    for (const level of [1, 2, 3] as const) {
      for (let seed = 0; seed < 20; seed += 1) {
        if (runPilot({ level, difficulty: 'casual', mode: 'human', seed }).outcome === 'EXTRACTED') casualClears += 1;
        if (runPilot({ level, difficulty: 'touch_grass', mode: 'human', seed }).outcome === 'EXTRACTED') touchGrassClears += 1;
      }
    }
    console.info(`Pilot eval: Casual human=${casualClears}/${total} (${((casualClears / total) * 100).toFixed(1)}%), Touch Grass human=${touchGrassClears}/${total} (${((touchGrassClears / total) * 100).toFixed(1)}%)`);
    expect(casualClears / total).toBeGreaterThanOrEqual(0.7);
    expect(touchGrassClears / total).toBeLessThan(0.05);
  });
});
