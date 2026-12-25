import type { LevelId } from '../engine/campaign';
import { DEFAULT_DIFFICULTY, nextDifficulty, type DifficultyId } from '../engine/difficulty';
import type { DiveSessionLog } from '../shared/contracts';

export function getDebriefNavigation(
  log: Pick<DiveSessionLog, 'levelId' | 'outcome' | 'difficulty'>,
  synthetic: boolean,
  fastLaunch: boolean,
) {
  const replay: LevelId | null = log.levelId ?? null;
  const currentDifficulty: DifficultyId = log.difficulty ?? DEFAULT_DIFFICULTY;
  const extracted = log.outcome === 'EXTRACTED';
  const nextDiff: DifficultyId | null = extracted && replay !== null ? nextDifficulty(currentDifficulty) : null;
  return {
    replay,
    difficulty: currentDifficulty,
    nextDifficulty: nextDiff,
    topDifficultyCleared: extracted && replay !== null && nextDiff === null,
    launch: synthetic ? 'fixture' : fastLaunch ? 'fast' : 'approval',
  } as const;
}
