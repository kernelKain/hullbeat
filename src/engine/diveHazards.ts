import { CAMPAIGN_LEVELS, type LevelId } from './campaign';
import type { Sector } from './predatorAi';

export interface BlackoutZone {
  readonly id: string;
  readonly startX: number;
  readonly endX: number;
}

export interface DiveHazards {
  readonly searchlightSectors: readonly Sector[];
  readonly blackoutZones: readonly BlackoutZone[];
}

export interface BlackoutView {
  zone: BlackoutZone;
  reveal: 'NONE' | 'SONAR' | 'DEEP_ECHO';
  sightRange: number;
}

export const CANYON_HAZARDS: DiveHazards = {
  searchlightSectors: [2, 3],
  blackoutZones: [
    { id: 'narrows-blackout', startX: 1130, endX: 1320 },
    { id: 'hadal-blackout', startX: 2290, endX: 2490 },
  ],
};

export function diveHazards(levelId?: LevelId): DiveHazards {
  if (!levelId) return CANYON_HAZARDS;
  const { searchlightSectors, blackouts } = CAMPAIGN_LEVELS[levelId];
  return { searchlightSectors, blackoutZones: blackouts };
}

export function blackoutZoneAt(hazards: DiveHazards, x: number): BlackoutZone | null {
  return hazards.blackoutZones.find(zone => x >= zone.startX && x <= zone.endX) ?? null;
}

export function blackoutView(zone: BlackoutZone | null, deepEcho: boolean, sonar: boolean): BlackoutView | null {
  if (!zone) return null;
  if (deepEcho) return { zone, reveal: 'DEEP_ECHO', sightRange: 620 };
  if (sonar) return { zone, reveal: 'SONAR', sightRange: 135 };
  return { zone, reveal: 'NONE', sightRange: 50 };
}
