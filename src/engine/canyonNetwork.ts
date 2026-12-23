import { CAMPAIGN_LEVELS, LEVEL_IDS, type LevelId } from './campaign';
import { centerY, type Point, type Sector } from './predatorAi';

export type RoadSide = 'NORTH' | 'SOUTH';
export interface CanyonRoad { readonly side: RoadSide; readonly name: string }

export interface CanyonFork {
  readonly sector: Sector;
  readonly startX: number;
  readonly endX: number;
  readonly north: CanyonRoad;
  readonly south: CanyonRoad;
  envelope(x: number): number;
  islandHalfWidthAt(x: number): number;
  islandCenterY(x: number): number;
  northCenterY(x: number): number;
  southCenterY(x: number): number;
}

interface YBand { minY: number; maxY: number }
interface CanyonBounds extends YBand { island: YBand | null }

export const CANYON_END_X = 3000;
const HALF_WIDTHS = { 1: 150, 2: 125, 3: 85 } as const;
const WALL_FLARE = 115;
const ISLAND_HALF_WIDTH = 52;
const ISLAND_OFFSET = 28;
const CONTACT_MARGIN = 0.0001;

function makeFork(sector: Sector, startX: number, endX: number, north: string, south: string): CanyonFork {
  const envelope = (x: number) => x > startX && x < endX
    ? Math.sin(Math.PI * (x - startX) / (endX - startX)) ** 2 : 0;
  const islandCenterY = (x: number) => centerY(x) + ISLAND_OFFSET;
  const guideOffset = (x: number) => 12 + 90 * envelope(x);
  return {
    sector, startX, endX,
    north: { side: 'NORTH', name: north },
    south: { side: 'SOUTH', name: south },
    envelope, islandCenterY,
    islandHalfWidthAt: (x) => ISLAND_HALF_WIDTH * envelope(x),
    northCenterY: (x) => islandCenterY(x) - guideOffset(x),
    southCenterY: (x) => islandCenterY(x) + guideOffset(x),
  };
}

export const CANYON_FORKS: readonly CanyonFork[] = [
  makeFork(1, 340, 720, 'KELP SANCTUARY', 'SMUGGLER TRENCH'),
  makeFork(2, 1260, 1680, 'FREIGHTER GRAVEYARD', 'WRECK BYPASS'),
  makeFork(3, 2160, 2580, 'OBSIDIAN ARCHWAY', 'MAGMA RAVINE'),
];

export function canyonLength(levelId?: LevelId): number {
  return levelId ? CAMPAIGN_LEVELS[levelId].lengthM : CANYON_END_X;
}

export function sectorStart(sector: Sector, levelId?: LevelId): number {
  return canyonLength(levelId) * (sector - 1) / 3;
}

export function sectorAt(x: number, levelId?: LevelId): Sector {
  return x >= sectorStart(3, levelId) ? 3 : x >= sectorStart(2, levelId) ? 2 : 1;
}

const CAMPAIGN_FORKS = new Map(LEVEL_IDS.map(id => [id, CAMPAIGN_LEVELS[id].forks.map(fork =>
  makeFork(sectorAt(fork.startX, id), fork.startX, fork.endX, fork.north, fork.south))] as const));

export function canyonForks(levelId?: LevelId): readonly CanyonFork[] {
  return levelId ? CAMPAIGN_FORKS.get(levelId)! : CANYON_FORKS;
}

export function halfWidth(sector: Sector): number {
  return HALF_WIDTHS[sector];
}

function forkAt(x: number, levelId?: LevelId): CanyonFork | undefined {
  return canyonForks(levelId).find((fork) => x > fork.startX && x < fork.endX);
}

export function canyonOuterHalfWidthAt(x: number, levelId?: LevelId): number {
  return halfWidth(sectorAt(x, levelId)) + WALL_FLARE * (forkAt(x, levelId)?.envelope(x) ?? 0);
}

export function canyonBoundsAt(x: number, levelId?: LevelId): CanyonBounds {
  const center = centerY(x);
  const width = canyonOuterHalfWidthAt(x, levelId);
  const islandWidth = forkAt(x, levelId)?.islandHalfWidthAt(x) ?? 0;
  const islandCenter = center + ISLAND_OFFSET;
  return {
    minY: center - width,
    maxY: center + width,
    island: islandWidth > 0 ? { minY: islandCenter - islandWidth, maxY: islandCenter + islandWidth } : null,
  };
}

export function isInsideCanyon(x: number, y: number, padding = 0, levelId?: LevelId): boolean {
  if (!(x >= 0 && x <= canyonLength(levelId))) return false;
  const { minY, maxY, island } = canyonBoundsAt(x, levelId);
  return y - padding > minY && y + padding < maxY
    && (!island || y + padding < island.minY || y - padding > island.maxY);
}

export function activeRoadAt(x: number, y: number, levelId?: LevelId): CanyonRoad | null {
  const fork = forkAt(x, levelId);
  if (!fork || !isInsideCanyon(x, y, 0, levelId)) return null;
  return y < fork.islandCenterY(x) ? fork.north : fork.south;
}

export function roadFeatureY(x: number, offset: number, radius: number, levelId?: LevelId): number {
  const preferred = centerY(x) + offset;
  const { minY, maxY, island } = canyonBoundsAt(x, levelId);
  if (!island) return levelId ? Math.max(minY + radius + 2, Math.min(maxY - radius - 2, preferred)) : preferred;
  const padding = radius + 2;
  const innerMin = offset < 0 ? minY : island.maxY;
  const innerMax = offset < 0 ? island.minY : maxY;
  return innerMax - innerMin < 2 * padding
    ? (innerMin + innerMax) / 2
    : Math.max(innerMin + padding, Math.min(innerMax - padding, preferred));
}

export function resolveIslandCollision(
  player: Point, velocity: Point, padding = 0, previous?: Point, levelId?: LevelId,
): { player: Point; velocity: Point } {
  const fork = forkAt(player.x, levelId);
  if (!fork) return { player, velocity };
  const reference = previous && previous.x > fork.startX && previous.x < fork.endX ? previous : player;
  const side = reference.y <= fork.islandCenterY(reference.x) ? -1 : 1;
  const edgeAt = (x: number) => fork.islandCenterY(x) + side * fork.islandHalfWidthAt(x);
  const edge = edgeAt(player.x) + side * (padding + CONTACT_MARGIN);
  if ((player.y - edge) * side >= 0) return { player, velocity };

  const slope = edgeAt(player.x + 0.5) - edgeAt(player.x - 0.5);
  const ny = side / Math.hypot(1, slope);
  const nx = -slope * ny;
  const inwardSpeed = Math.min(0, velocity.x * nx + velocity.y * ny);
  return {
    player: { x: player.x, y: edge },
    velocity: { x: velocity.x - inwardSpeed * nx, y: velocity.y - inwardSpeed * ny },
  };
}
