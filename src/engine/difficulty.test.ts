import { describe, expect, it } from 'vitest';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, DIFFICULTY_IDS, isDifficultyId, nextDifficulty } from './difficulty';

describe('difficulty', () => {
  it('gets harder at every step', () => {
    const specs = DIFFICULTY_IDS.map((id) => DIFFICULTIES[id]);
    for (const [a, b] of specs.slice(1).map((next, i) => [specs[i]!, next] as const)) {
      expect(b.predatorSpeed).toBeGreaterThan(a.predatorSpeed);
      expect(b.hearingBonusM).toBeGreaterThan(a.hearingBonusM);
      expect(b.oxygenBurn).toBeGreaterThan(a.oxygenBurn);
      expect(b.signalWindowMs).toBeLessThan(a.signalWindowMs);
      expect(b.hull).toBeLessThanOrEqual(a.hull);
      expect(b.retries).toBeLessThanOrEqual(a.retries);
      expect(b.signalsPerGate).toBeGreaterThanOrEqual(a.signalsPerGate);
      expect(b.pulseAlertBpm).toBeLessThan(a.pulseAlertBpm);
      expect(b.dontLookCount).toBeGreaterThanOrEqual(a.dontLookCount);
      expect(b.scareGapMs).toBeLessThan(a.scareGapMs);
      expect(b.scareStrength).toBeGreaterThan(a.scareStrength);
    }
  });

  it('defaults to tryhard and walks next difficulty cleanly', () => {
    expect(DEFAULT_DIFFICULTY).toBe('tryhard');
    expect(isDifficultyId('touch_grass')).toBe(true);
    expect(isDifficultyId('impossible')).toBe(false);
    expect(nextDifficulty('casual')).toBe('tryhard');
    expect(nextDifficulty('tryhard')).toBe('no_mercy');
    expect(nextDifficulty('no_mercy')).toBe('skill_issue');
    expect(nextDifficulty('skill_issue')).toBe('touch_grass');
    expect(nextDifficulty('touch_grass')).toBeNull();
    expect(DIFFICULTIES.touch_grass.warning).toBe('Technically possible. Go outside.');
  });
});
