import type { ComposureGrade, DiveSessionLog } from '../shared/contracts';
import { DEFAULT_DIFFICULTY, type DifficultyId } from './difficulty';
import type { Sector } from './predatorAi';

export const LEVEL_IDS = [1, 2, 3] as const;
export type LevelId = typeof LEVEL_IDS[number];

export interface CampaignFork {
  startX: number;
  endX: number;
  north: string;
  south: string;
}

export interface CampaignLevel {
  id: LevelId;
  name: string;
  lengthM: number;
  checkpointXs: readonly number[];
  gateXs: readonly number[];
  forks: readonly CampaignFork[];
  predatorSpeed: number;
  searchlightSectors: readonly Sector[];
  blackouts: readonly { id: string; startX: number; endX: number }[];
}

export const CAMPAIGN_LEVELS: Readonly<Record<LevelId, CampaignLevel>> = {
  1: {
    id: 1, name: 'THE SUNLIT SHELF', lengthM: 3600,
    checkpointXs: [1140, 2370], gateXs: [900, 1970, 3210], predatorSpeed: 0.92,
    searchlightSectors: [], blackouts: [],
    forks: [
      { startX: 380, endX: 790, north: 'KELP SANCTUARY', south: 'SMUGGLER TRENCH' },
      { startX: 1420, endX: 1830, north: 'SUNRAY PASS', south: 'SAND CHANNEL' },
    ],
  },
  2: {
    id: 2, name: 'THE SUNKEN GRAVEYARD', lengthM: 4400,
    checkpointXs: [1350, 2520, 3650], gateXs: [1100, 2100, 2920, 4030], predatorSpeed: 1.08,
    searchlightSectors: [2], blackouts: [{ id: 'wreck-blackout', startX: 1770, endX: 2020 }],
    forks: [
      { startX: 500, endX: 1010, north: 'SUNKEN QUAY', south: 'MOORING TRENCH' },
      { startX: 1690, endX: 2050, north: 'FREIGHTER GRAVEYARD', south: 'WRECK BYPASS' },
      { startX: 3270, endX: 3580, north: 'SPLINTERED HULL', south: 'BALLAST PASS' },
    ],
  },
  3: {
    id: 3, name: 'THE HADAL CALDERA', lengthM: 5200,
    checkpointXs: [1020, 2090, 3350, 4630], gateXs: [920, 1680, 2890, 3810, 4890], predatorSpeed: 1.18,
    searchlightSectors: [2, 3], blackouts: [
      { id: 'ash-blackout', startX: 1980, endX: 2310 },
      { id: 'caldera-blackout', startX: 4090, endX: 4510 },
    ],
    forks: [
      { startX: 440, endX: 820, north: 'BASALT RIDGE', south: 'ASH GULLY' },
      { startX: 1130, endX: 1570, north: 'OBSIDIAN ARCHWAY', south: 'LAVA TUBE' },
      { startX: 2340, endX: 2790, north: 'CINDER BRIDGE', south: 'FISSURE RUN' },
      { startX: 4160, endX: 4540, north: 'CALDERA RIM', south: 'MAGMA RAVINE' },
    ],
  },
};

export interface BestGrades {
  readonly silentRunning: ComposureGrade;
  readonly composure: ComposureGrade;
}

export type LevelGradesByDifficulty = Readonly<Partial<Record<DifficultyId, BestGrades>>>;

export interface CampaignProgress {
  readonly version: 2;
  readonly completed: Readonly<Partial<Record<LevelId, LevelGradesByDifficulty>>>;
}

type CampaignResult = Pick<DiveSessionLog, 'outcome' | 'silentRunningGrade' | 'difficulty' | 'assisted' | 'unranked' | 'synthetic'>
  & { composure?: { grade: ComposureGrade } };

const GRADES = ['C', 'B', 'A', 'S'] as const;
export function isCampaignGrade(value: unknown): value is ComposureGrade {
  return GRADES.some(grade => grade === value);
}

export function createCampaignProgress(): CampaignProgress {
  return { version: 2, completed: {} };
}

export function getBestGrades(progress: CampaignProgress, id: LevelId, difficulty: DifficultyId = DEFAULT_DIFFICULTY): BestGrades | undefined {
  return progress.completed[id]?.[difficulty];
}

export function countClearedLevels(progress: CampaignProgress, difficulty?: DifficultyId): number {
  return LEVEL_IDS.filter((id) => {
    const entry = progress.completed[id];
    if (!entry) return false;
    return difficulty ? Boolean(entry[difficulty]) : Object.keys(entry).length > 0;
  }).length;
}

function bestGrade(previous: ComposureGrade | undefined, next: ComposureGrade): ComposureGrade {
  return previous && GRADES.indexOf(previous) > GRADES.indexOf(next) ? previous : next;
}

export function completeCampaignLevel(
  progress: CampaignProgress,
  id: LevelId,
  result: CampaignResult,
  difficulty: DifficultyId = result.difficulty ?? DEFAULT_DIFFICULTY,
): CampaignProgress {
  if (result.outcome !== 'EXTRACTED' || result.assisted || result.unranked || result.synthetic) return progress;
  const levelEntry = progress.completed[id];
  const previous = levelEntry?.[difficulty];
  const silentRunning = bestGrade(previous?.silentRunning, isCampaignGrade(result.silentRunningGrade) ? result.silentRunningGrade : 'C');
  const composure = bestGrade(previous?.composure, result.composure?.grade ?? 'C');
  if (previous?.silentRunning === silentRunning && previous.composure === composure) return progress;
  return {
    ...progress,
    completed: {
      ...progress.completed,
      [id]: { ...levelEntry, [difficulty]: { silentRunning, composure } },
    },
  };
}
