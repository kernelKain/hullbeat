import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import {
  BloomPerformanceGovernor,
  createCausticFloorMaterial,
  createVolumetricBeamMaterial,
} from './abyssalShaders';
import {
  createBasaltTextureSet,
  createHullMetalTextureSet,
  type ProceduralTextureSet,
} from './proceduralTextures';
import { MarineLifeSystem } from './marineLife';
import { buildLevelEnvironment } from './levelEnvironment';
import { disposeSceneGraph, scheduleContextRelease } from './sceneResources';
import { createBiometricWorld, type ListeningGate } from '../../engine/biometricGameplay';
import type { LevelId } from '../../engine/campaign';
import { canyonBoundsAt, canyonForks, canyonLength, canyonOuterHalfWidthAt, roadFeatureY, sectorStart, type CanyonFork } from '../../engine/canyonNetwork';
import { centerY, type Point, type Sector } from '../../engine/predatorAi';
import { ARCH_ALTITUDE, ARCH_HALF_HEIGHT, createWorldFeatures, halfWidth, MAX_ALTITUDE, MOVE_PER_SECOND, sectorAt, type RockPillar } from '../../engine/stealthEngine';
import type { ConsoleFrame } from '../fixtureDive';

export type CameraMode = 'chase' | 'cockpit';
export interface AbyssalSceneOptions { canvas: HTMLCanvasElement; width: number; height: number; dpr?: number; levelId?: LevelId }
export interface ScareVisualState {
  shakeIntensity: number;
  brownoutFactor: number;
  silhouetteProgress: number | null;
}

export interface BiomePalette {
  fogHex: number;
  ambientSkyHex: number;
  ambientGroundHex: number;
  rockHex: number;
  rockEmissiveHex: number;
  wireHex: number;
}

type XYZ = [number, number, number];
type GlowMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

const FOG = { 1: 0.0038, 2: 0.0048, 3: 0.0062 };
const SEA = 0x041417;
const FLOOR = -24;
const MINT = 0x4fffb0;
const AMBER = 0xffb84d;
const RED = 0xff5c5c;
const CYAN = 0x69f0ff;
const GOLD = 0xffd166;
const BASE_HEADLIGHT_INTENSITY = 1600;
const PING_MS = 4000;
const EXPLOSION_MS = 900;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const { clamp, lerp } = THREE.MathUtils;

const BIOMES: Record<Sector, BiomePalette> = {
  1: { fogHex: 0x041417, ambientSkyHex: 0x44b8a8, ambientGroundHex: 0x081c18, rockHex: 0x11312c, rockEmissiveHex: 0x061b17, wireHex: MINT },
  2: { fogHex: 0x0e0c09, ambientSkyHex: 0x9e7448, ambientGroundHex: 0x181009, rockHex: 0x261d17, rockEmissiveHex: 0x1a0e07, wireHex: AMBER },
  3: { fogHex: 0x12060b, ambientSkyHex: 0x9a3d52, ambientGroundHex: 0x1b070c, rockHex: 0x241019, rockEmissiveHex: 0x26080f, wireHex: RED },
};

function mixHex(a: number, b: number, t: number): number {
  const f = clamp(t, 0, 1);
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff;
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff;
  return (Math.round(lerp(ar, br, f)) << 16) | (Math.round(lerp(ag, bg, f)) << 8) | Math.round(lerp(ab, bb, f));
}

function blendBiomes(a: BiomePalette, b: BiomePalette, t: number): BiomePalette {
  return {
    fogHex: mixHex(a.fogHex, b.fogHex, t),
    ambientSkyHex: mixHex(a.ambientSkyHex, b.ambientSkyHex, t),
    ambientGroundHex: mixHex(a.ambientGroundHex, b.ambientGroundHex, t),
    rockHex: mixHex(a.rockHex, b.rockHex, t),
    rockEmissiveHex: mixHex(a.rockEmissiveHex, b.rockEmissiveHex, t),
    wireHex: t < 0.5 ? a.wireHex : b.wireHex,
  };
}

export function sectorBiomePalette(x: number): BiomePalette {
  const band = 160;
  if (x <= 1000 - band) return { ...BIOMES[1] };
  if (x < 1000 + band) return blendBiomes(BIOMES[1], BIOMES[2], (x - (1000 - band)) / (band * 2));
  if (x <= 2000 - band) return { ...BIOMES[2] };
  if (x < 2000 + band) return blendBiomes(BIOMES[2], BIOMES[3], (x - (2000 - band)) / (band * 2));
  return { ...BIOMES[3] };
}

export function headlightIntensity(baseIntensity: number, brownoutFactor: number): number {
  const factor = Number.isFinite(brownoutFactor) ? clamp(brownoutFactor, 0.15, 1) : 1;
  return Math.round(baseIntensity * factor);
}

export function boostFov(boosting: boolean, reducedMotion: boolean): number {
  return boosting && !reducedMotion ? 72 : 62;
}

export function toWorldPosition({ x, y, z = 0 }: Point & { z?: number }, elevation = 0): XYZ { return [x, z + elevation, y]; }
export function sectorFogDensity(sector: Sector): number { return FOG[sector]; }
export function cameraPose({ x, y, z = 0 }: Point & { z?: number }, mode: CameraMode, pitch = 0): { position: XYZ; target: XYZ } {
  return mode === 'chase'
    ? { position: [x - 44, z + 17, y], target: [x + 95, z - 2 + pitch * 18, y] }
    : { position: [x + 10, z + 2.5, y], target: [x + 140, z - 1 + pitch * 60, y] };
}
export function sonarWaveProgress(elapsedMs: number, pingUntilMs: number): number | null {
  const remaining = pingUntilMs - elapsedMs;
  return Number.isFinite(remaining) && remaining > 0 ? clamp(1 - remaining / PING_MS, 0, 1) : null;
}
export function isWebGLAvailable(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const context = document.createElement('canvas').getContext('webgl2');
    if (!context || context.isContextLost?.()) return false;
    context.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function seed(n: number) {
  const hash = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return hash - Math.floor(hash);
}

function grid(columns: number, rows: number, vertex: (column: number, row: number) => XYZ) {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    const u = column / Math.max(1, columns - 1);
    for (let row = 0; row < rows; row += 1) {
      const v = row / Math.max(1, rows - 1);
      positions.push(...vertex(column, row));
      uvs.push(u, v);
      if (column > 0 && row > 0) {
        const i = column * rows + row;
        indices.push(i - rows - 1, i - 1, i, i - rows - 1, i, i - rows);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function solid<M extends THREE.Material>(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: M, position: XYZ = [0, 0, 0], scale?: XYZ) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  if (scale) mesh.scale.set(...scale);
  parent.add(mesh);
  return mesh;
}

function glow(parent: THREE.Object3D, geometry: THREE.BufferGeometry, color: number, opacity: number, position?: XYZ): GlowMesh {
  const material = new THREE.MeshBasicMaterial({
    color, opacity, transparent: opacity < 1, depthWrite: opacity === 1,
    blending: opacity < 1 ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false,
  });
  return solid(parent, geometry, material, position);
}

function pointLight(parent: THREE.Object3D, color: number, intensity: number, distance: number, position: XYZ) {
  const light = new THREE.PointLight(color, intensity, distance);
  light.position.set(...position);
  parent.add(light);
  return light;
}

function flatRing(parent: THREE.Object3D, geometry: THREE.BufferGeometry, color: number, opacity: number, position?: XYZ) {
  const ring = glow(parent, geometry, color, opacity, position);
  ring.rotation.x = -Math.PI / 2;
  return ring;
}

function seamountHeight(fork: CanyonFork, x: number, across: number): number {
  const crown = 44 + 9 * Math.sin(x * 0.064 + fork.sector) + 5 * Math.sin(x * 0.164 + across * 6);
  const profile = Math.pow(Math.max(0, 1 - Math.abs(across) ** 1.75), 0.45);
  return Math.sqrt(fork.envelope(x)) * crown * profile;
}

export function createSeamountGeometry(fork: CanyonFork): THREE.BufferGeometry {
  const steps = 64;
  const rows = 17;
  return grid(steps + 1, rows, (col, row) => {
    const x = lerp(fork.startX, fork.endX, col / steps);
    const across = clamp((row - 1) / (rows - 3) * 2 - 1, -1, 1);
    const z = fork.islandCenterY(x) + across * fork.islandHalfWidthAt(x);
    return [x, row === 0 || row === rows - 1 ? FLOOR - 4 : seamountHeight(fork, x, across), z];
  });
}

function addSeamounts(scene: THREE.Scene, rock: THREE.MeshStandardMaterial, wire: THREE.LineBasicMaterial, levelId?: LevelId, campaign?: BiomePalette) {
  const reef = new THREE.IcosahedronGeometry(1, 0);
  const shaft = new THREE.CylinderGeometry(0.64, 1.22, 20, 7);
  const cap = new THREE.OctahedronGeometry(3.8);
  const halo = new THREE.TorusGeometry(5.4, 0.27, 5, 16);
  halo.rotateX(-Math.PI / 2);
  const beam = new THREE.ConeGeometry(5.8, 24, 10, 1, true);
  beam.rotateX(Math.PI);
  const metal = new THREE.MeshStandardMaterial({ color: 0x566868, metalness: 0.72, roughness: 0.49 });
  const colors = [CYAN, AMBER] as const;
  const lenses = colors.map((color) => new THREE.MeshBasicMaterial({ color, toneMapped: false }));
  const beams = colors.map((color) => createVolumetricBeamMaterial(color, 0.34));
  const ledges = colors.map((color) => new THREE.MeshStandardMaterial({
    color: rock.color, emissive: color, emissiveIntensity: 0.22, roughness: 0.77,
  }));
  for (const fork of canyonForks(levelId)) {
    const geometry = createSeamountGeometry(fork);
    const basalt = rock.clone();
    const palette = campaign ?? BIOMES[fork.sector];
    basalt.color.setHex(mixHex(palette.rockHex, 0x75989b, campaign && levelId === 3 ? 0.12 : 0.42));
    basalt.emissive.setHex(mixHex(palette.rockEmissiveHex, 0x203637, campaign && levelId === 3 ? 0.08 : 0.35));
    const island = new THREE.Mesh(geometry, basalt);
    island.name = `central-seamount-${fork.sector}`;
    island.add(new THREE.LineSegments(new THREE.WireframeGeometry(geometry), wire));
    scene.add(island);

    for (const [i, path] of [fork.northCenterY, fork.southCenterY].entries()) {
      const side = i === 0 ? -1 : 1;
      const lens = lenses[i]!;
      for (const fraction of [0.19, 0.43, 0.78]) {
        const x = lerp(fork.startX, fork.endX, fraction);
        const z = path(x) + side * 5;
        solid(scene, shaft, metal, [x, -11, z]);
        solid(scene, cap, lens, [x, 1.2, z], [1.1, 0.9, 1.1]);
        solid(scene, halo, lens, [x, -1.9, z]);
        solid(scene, beam, beams[i]!, [x, 13.7, z]);
      }
      for (let j = 0; j < 16; j += 1) {
        const x = lerp(fork.startX, fork.endX, (j + 2 + seed(j * 14 + i)) / 20);
        const across = side * (0.85 + seed(j * 21 + i) * 0.12);
        const z = fork.islandCenterY(x) + across * fork.islandHalfWidthAt(x);
        const y = seamountHeight(fork, x, across);
        const ledge = solid(scene, reef, ledges[i]!, [x, y, z], [5.3 + seed(j * 3) * 5.5, 1.2, 2.1]);
        ledge.rotation.y = seed(j * 19 + i) - 0.5;
      }
    }
  }
}

function trench(scene: THREE.Scene, sphere: THREE.SphereGeometry, basalt: ProceduralTextureSet, levelId?: LevelId, campaign?: BiomePalette) {
  const rock = new THREE.MeshStandardMaterial({
    color: BIOMES[1].rockHex,
    emissive: BIOMES[1].rockEmissiveHex,
    map: basalt.map,
    bumpMap: basalt.bumpMap,
    bumpScale: 3.4,
    roughness: 0.86,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  const wire = new THREE.LineBasicMaterial({ color: MINT, transparent: true, opacity: 0, depthWrite: false });
  const end = canyonLength(levelId) + 120;
  const ratio = canyonLength(levelId) / 3000;
  const columns = Array.from({ length: Math.ceil((end + 120) / 12.5) + 1 }, (_, i) => Math.min(end, -120 + i * 12.5));
  const transitions = [sectorStart(2, levelId), sectorStart(3, levelId)];
  for (const x of transitions) columns.push(x - 0.01, x);
  for (const fork of canyonForks(levelId)) columns.push(fork.startX, fork.endX);
  columns.sort((a, b) => a - b);
  const levels = [-24, -17, -8, 0, 10, 23, 34, 42];
  for (const side of [-1, 1]) {
    const wall = grid(columns.length, levels.length, (column, row) => {
      const x = columns[column]!;
      const y = levels[row]!;
      const width = canyonOuterHalfWidthAt(x, levelId);
      const noise = seed(Math.floor(x / 25) * 23 + row * 43 + side * 7);
      const relief = y === 0 || y === FLOOR ? 0 : Math.sin(x / 36 + row * 1.8) * 6 + (noise - 0.25) * 16;
      const height = row > 3 ? y + 5 * Math.sin(x / 48 + row * 0.7) + noise * 5 : y;
      return [x, height, centerY(x) + side * (width + relief)];
    });
    const surface = new THREE.Mesh(wall, rock);
    surface.add(new THREE.LineSegments(new THREE.WireframeGeometry(wall), wire));
    scene.add(surface);
  }
  const sediment = grid(columns.length, 17, (column, row) => {
    const x = columns[column]!;
    const across = row / 8 - 1;
    const relief = 2.4 * Math.sin(x / 40 + row * 0.7) * Math.cos(row * 1.5) * (1 - Math.abs(across));
    return [x, FLOOR + relief, centerY(x) + across * (canyonOuterHalfWidthAt(x, levelId) + 1)];
  });
  const floorMaterial = createCausticFloorMaterial(levelId);
  scene.add(new THREE.Mesh(sediment, floorMaterial));
  addSeamounts(scene, rock, wire, levelId, campaign);

  if (levelId) return { wire, rock, floorMaterial, godRayMat: null, magmaFissures: [] };

  // Sector 1 volumetric twilight sunbeam god-rays descending from surface
  const godRayGeo = new THREE.ConeGeometry(28, 128, 20, 1, true);
  const godRayMat = createVolumetricBeamMaterial(0x52f2df, 0.16);
  for (let i = 0; i < 7; i += 1) {
    const x = (130 + i * 130) * ratio;
    const z = centerY(x) + (i % 2 === 0 ? -24 : 26);
    const ray = new THREE.Mesh(godRayGeo, godRayMat);
    ray.position.set(x, 38, z);
    ray.rotation.set(0.12 * (i % 2 ? 1 : -1), 0, -0.22);
    scene.add(ray);
  }

  // Sector 1 biome props: bioluminescent twilight spore clusters
  const stalkGeo = new THREE.CylinderGeometry(0.35, 0.7, 7, 5);
  const stalkMat = new THREE.MeshStandardMaterial({ color: 0x14453d, roughness: 0.85 });
  for (let i = 0; i < 14; i += 1) {
    const x = (160 + i * 60) * ratio;
    const side = i % 2 === 0 ? 1 : -1;
    const z = centerY(x) + side * (canyonOuterHalfWidthAt(x, levelId) - 18 - seed(i * 19) * 34);
    solid(scene, stalkGeo, stalkMat, [x, FLOOR + 3.5, z]);
    const bulb = glow(scene, sphere, i % 3 === 0 ? CYAN : MINT, 0.75, [x, FLOOR + 7.2, z]);
    bulb.scale.setScalar(1.3 + seed(i * 11) * 0.9);
  }

  // Sector 2 biome props: sunken riveted shipwreck bulkheads + amber lava floor cracks
  const wreckSteel = new THREE.MeshStandardMaterial({ color: 0x3b2c23, emissive: 0x150d08, metalness: 0.65, roughness: 0.65 });
  const plateGeo = new THREE.BoxGeometry(22, 10, 3.2);
  const ribGeo = new THREE.TorusGeometry(9, 0.65, 6, 12, Math.PI);
  for (let i = 0; i < 8; i += 1) {
    const x = (1090 + i * 112) * ratio;
    const side = i % 2 === 0 ? 1 : -1;
    const z = centerY(x) + side * (canyonOuterHalfWidthAt(x, levelId) - 24);
    const hullPlate = solid(scene, plateGeo, wreckSteel, [x, FLOOR + 4.2, z]);
    hullPlate.rotation.set(side * 0.25, side * 0.32, 0.14 * (i % 2 ? 1 : -1));
    const rib = solid(scene, ribGeo, wreckSteel, [x + 8, FLOOR + 1.5, z - side * 4]);
    rib.rotation.y = Math.PI / 2 + side * 0.2;
    const crack = glow(scene, new THREE.BoxGeometry(16, 0.5, 2.2), AMBER, 0.62, [x - 14, FLOOR + 0.35, roadFeatureY(x - 14, -side * 22, 9, levelId)]);
    crack.rotation.y = 0.4 * side;
  }

  // Sector 3 biome props: volcanic crimson magma fissures
  const magmaFissures: GlowMesh[] = [];
  for (let i = 0; i < 12; i += 1) {
    const x = (2060 + i * 78) * ratio;
    const side = i % 2 === 0 ? 1 : -1;
    const z = roadFeatureY(x, side * (16 + seed(i * 31) * 32), 13, levelId);
    const fissure = glow(scene, new THREE.BoxGeometry(20 + seed(i * 7) * 14, 0.65, 2.6), i % 3 === 0 ? AMBER : RED, 0.72, [x, FLOOR + 0.4, z]);
    fissure.rotation.y = (seed(i * 13) - 0.5) * 1.1;
    magmaFissures.push(fissure);
  }

  for (const [index, x] of transitions.entries()) {
    const center = centerY(x);
    const w = halfWidth(sectorAt(x, levelId));
    const arch = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x - 7, FLOOR, center - w),
      new THREE.Vector3(x - 2, 24, center - w + 3),
      new THREE.Vector3(x + 2, 43, center - w * 0.63),
      new THREE.Vector3(x + 9, 55, center + w * 0.08),
      new THREE.Vector3(x - 5, 36, center + w * 0.78),
      new THREE.Vector3(x - 7, FLOOR, center + w),
    ]);
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(arch, 26, 8, 5, false), rock));
    const color = index === 0 ? AMBER : RED;
    const beacon = glow(scene, new THREE.BoxGeometry(7, 3, 15), color, 0.93, [x - 13, 33, center]);
    beacon.rotation.z = -0.14;
  }
  return { wire, rock, floorMaterial, godRayMat, magmaFissures };
}

function extraction(scene: THREE.Scene, endX: number) {
  const gate = new THREE.Group();
  gate.position.set(endX, 5, centerY(endX));
  scene.add(gate);
  const metal = new THREE.MeshStandardMaterial({
    color: 0x2c5047, metalness: 0.78, roughness: 0.34, emissive: 0x0c3a2f,
  });
  const tunnel = solid(gate, new THREE.CylinderGeometry(24.5, 24.5, 68, 28, 1, true), new THREE.MeshStandardMaterial({
    color: 0x163832, emissive: 0x0a2a24, metalness: 0.72, roughness: 0.42, side: THREE.DoubleSide,
  }), [34, 0, 0]);
  tunnel.rotation.z = Math.PI / 2;
  for (const xOff of [10, 28, 46, 62]) {
    const rib = glow(gate, new THREE.TorusGeometry(23.2, 0.55, 6, 36), xOff % 20 === 10 ? MINT : CYAN, 0.65, [xOff, 0, 0]);
    rib.rotation.y = Math.PI / 2;
  }
  const frame = solid(gate, new THREE.TorusGeometry(26, 2.5, 8, 36), metal);
  frame.rotation.y = Math.PI / 2;
  const aperture = glow(gate, new THREE.TorusGeometry(23.6, 0.72, 8, 40), MINT, 0.96);
  aperture.rotation.y = Math.PI / 2;
  const halo = new THREE.Group();
  gate.add(halo);
  const rim = glow(halo, new THREE.TorusGeometry(29.5, 0.38, 6, 40), CYAN, 0.78);
  rim.rotation.y = Math.PI / 2;
  const stud = new THREE.BoxGeometry(2.2, 4.2, 7.2);
  for (let i = 0; i < 8; i += 1) {
    const angle = i * TAU / 8;
    glow(halo, stud, i % 2 === 0 ? MINT : AMBER, 1, [0, Math.cos(angle) * 29.5, Math.sin(angle) * 29.5]).rotation.x = angle;
  }
  const innerIris = new THREE.Group();
  innerIris.position.x = 6;
  gate.add(innerIris);
  const finGeo = new THREE.BoxGeometry(1.4, 7, 3.2);
  for (let i = 0; i < 6; i += 1) {
    const angle = i * TAU / 6;
    solid(innerIris, finGeo, metal, [0, Math.cos(angle) * 20.5, Math.sin(angle) * 20.5]).rotation.x = angle + 0.35;
  }
  pointLight(gate, MINT, 1250, 220, [-10, 7, 0]);
  return { halo, innerIris };
}

function submarine(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry, hullTex: ProceduralTextureSet) {
  const root = new THREE.Group();
  const hull = new THREE.Group();
  root.add(hull);
  scene.add(root);
  const steel = new THREE.MeshStandardMaterial({
    color: 0x264844,
    map: hullTex.map,
    bumpMap: hullTex.bumpMap,
    bumpScale: 0.85,
    metalness: 0.72,
    roughness: 0.3,
    emissive: 0x11312a,
  });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc9a362, metalness: 0.78, roughness: 0.32, emissive: 0x3a2a12 });
  const dome = new THREE.MeshStandardMaterial({ color: 0x45d2bc, emissive: 0x74ffe8, emissiveIntensity: 0.85, metalness: 0.15, roughness: 0.12 });
  const box = new THREE.BoxGeometry(1, 1, 1);
  solid(hull, sphere, steel, [0, 0, 0], [12.3, 3.6, 4.9]);
  solid(hull, sphere, dome, [7.6, 0.7, 0], [4.9, 2.8, 3.25]);
  for (const [x, r] of [[-5.5, 4.25], [3.1, 4.65], [8.8, 3.05]] as const) {
    const trim = solid(hull, new THREE.TorusGeometry(r, 0.17, 7, 28), brass, [x, 0, 0], [1, 0.75, 1]);
    trim.rotation.y = Math.PI / 2;
  }
  solid(hull, sphere, steel, [-1.8, 3.45, 0], [3.2, 2.1, 1.23]);
  solid(hull, box, brass, [-2.3, 5.75, 0], [0.3, 0.95, 0.3]);
  const strobe = glow(hull, sphere, MINT, 0.85, [-2.3, 6.35, 0]);
  strobe.scale.setScalar(0.42);
  const beamShape = new THREE.ConeGeometry(32, 118, 28, 1, true);
  const beamMat = createVolumetricBeamMaterial(0x7efcf0, 0.24);
  const headlights: THREE.SpotLight[] = [];
  const headlamps: GlowMesh[] = [];
  const beams: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  for (const z of [-4.1, 4.1]) {
    solid(hull, sphere, steel, [-2.6, -0.55, z], [6.5, 1.35, 1.45]);
    const lamp = glow(hull, sphere, CYAN, 1, [3.25, -0.55, z]);
    lamp.scale.setScalar(0.72);
    headlamps.push(lamp);
    const source = new THREE.SpotLight(0xc2fff6, BASE_HEADLIGHT_INTENSITY, 310, 0.56, 0.68, 1.45);
    source.position.set(8, -0.5, z);
    source.target.position.set(170, -8, z * 2);
    root.add(source, source.target);
    headlights.push(source);
    const beam = new THREE.Mesh(beamShape, beamMat);
    beam.position.set(66, -3.2, z * 1.3);
    beam.rotation.z = Math.PI / 2 - 0.048;
    beam.rotation.y = z * -0.007;
    root.add(beam);
    beams.push(beam);
  }
  const bowLight = pointLight(hull, 0x6efbe8, 55, 42, [8.5, 1.5, 0]);
  const rotor = new THREE.Group();
  rotor.position.x = -12.15;
  hull.add(rotor);
  solid(rotor, sphere, brass, [0, 0, 0], [1.15, 0.8, 0.8]);
  for (let i = 0; i < 4; i += 1) {
    const angle = i * TAU / 4;
    solid(rotor, box, brass, [0, 1.75 * Math.cos(angle), 1.75 * Math.sin(angle)], [0.32, 2.7, 0.62]).rotation.x = angle + 0.24;
  }
  const exhaust = glow(hull, new THREE.ConeGeometry(2.6, 11, 16, 1, true), CYAN, 0.23, [-17.65, 0, 0]);
  exhaust.rotation.z = Math.PI / 2;
  exhaust.material.side = THREE.DoubleSide;
  const propBubbles = Array.from({ length: 8 }, () => {
    const b = glow(hull, sphere, CYAN, 0.45, [-14, 0, 0]);
    b.scale.setScalar(0.5);
    return b;
  });
  const aura = flatRing(root, ring, MINT, 0.53, [0, -4, 0]);
  return { root, hull, strobe, rotor, exhaust, propBubbles, aura, headlights, headlamps, bowLight, beams, beamMat };
}

function leviathan(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry, supportsApex: boolean) {
  const root = new THREE.Group();
  const tail = new THREE.Group();
  tail.position.x = -9;
  root.add(tail);
  scene.add(root);
  const skin = new THREE.MeshStandardMaterial({ color: 0x421c29, emissive: 0x240912, metalness: 0.22, roughness: 0.64 });
  const armor = new THREE.MeshStandardMaterial({ color: 0x260e1b, emissive: 0x1b0c15, roughness: 0.7 });
  const teeth = new THREE.MeshStandardMaterial({ color: 0xefe0c6, emissive: 0x6b4228, roughness: 0.55 });
  solid(root, sphere, skin, [-1.5, 0, 0], [12.5, 5.6, 5.2]);
  solid(root, sphere, armor, [7.2, -0.4, 0], [8.2, 4.4, 5.0]);
  const jaw = new THREE.Group();
  jaw.position.set(4.5, -2.5, 0);
  root.add(jaw);
  solid(jaw, sphere, skin, [4.6, -1.1, 0], [7.8, 1.65, 4.5]);
  const barb = new THREE.ConeGeometry(1, 1, 6);
  for (let i = 0; i < 7; i += 1) {
    solid(root, barb, armor, [7 - 2.2 * i, 5.4 - i * 0.12, 0], [0.85, 3.8 - i * 0.22, 0.7]).rotation.z = 0.37;
  }
  const eyes: GlowMesh[] = [];
  for (const z of [-1, 1]) {
    const eye = glow(root, sphere, 0xff3b3b, 0.98, [10.4, 1.55, z * 4.35]);
    eye.scale.set(1.25, 0.45, 0.65); // fierce glowing slit eyes
    eyes.push(eye);
    for (let i = 0; i < 6; i += 1) {
      // Longer curved upper razor fangs
      solid(root, barb, teeth, [14.8 - i * 1.25, -2.1, z * (1.55 + i * 0.56)], [0.34, 2.45, 0.3]).rotation.x = Math.PI + 0.24 * z;
      // Lower articulated jaw fangs
      solid(jaw, barb, teeth, [10.2 - i * 1.2, 0.35, z * (1.45 + i * 0.5)], [0.3, 2.15, 0.28]).rotation.x = -0.18 * z;
    }
    solid(root, sphere, armor, [-1, -0.7, 5.2 * z], [5.1, 0.45, 2.45]).rotation.y = z * 0.37;
  }
  solid(tail, sphere, skin, [-5, 0, 0], [8.2, 2.2, 1.75]);
  const fin = new THREE.Group();
  fin.position.x = -11;
  tail.add(fin);
  const shape = new THREE.Shape();
  shape.moveTo(2, 0);
  shape.lineTo(-4, 6.4).lineTo(-8.5, 7.6).lineTo(-5, 2.2).lineTo(-3, 0).lineTo(-6.5, -5.4).lineTo(-2, -4.2);
  shape.closePath();
  solid(fin, new THREE.ExtrudeGeometry(shape, { depth: 0.4, bevelEnabled: false }), armor);
  const rod = new THREE.QuadraticBezierCurve3(new THREE.Vector3(5, 4, 0), new THREE.Vector3(15.5, 13.5, 0), new THREE.Vector3(21, 3.9, 0));
  solid(root, new THREE.TubeGeometry(rod, 14, 0.38, 6, false), skin);
  const lure = glow(root, sphere, 0xff4a4a, 0.92, [21, 3.9, 0]);
  lure.scale.setScalar(1.45);
  const light = pointLight(root, 0xff4a4a, 2.4, 145, [21, 3.9, 0]);
  const detection = flatRing(root, ring, RED, 0.75, [0, -4, 0]);
  detection.scale.setScalar(17);
  detection.visible = false;
  const weakSpotHalo = glow(root, new THREE.TorusGeometry(9.5, 0.5, 8, 32), CYAN, 0.92, [4, 1.5, 0]);
  weakSpotHalo.rotation.y = Math.PI / 2;
  weakSpotHalo.visible = false;
  const crown = new THREE.Group();
  crown.visible = false;
  if (supportsApex) {
    crown.name = 'Apex Leviathan Crown';
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        const blade = solid(crown, barb, armor, [4.4 - 3.5 * i, 3.4 + i * 0.2, (2.7 + i * 0.52) * side], [1.15, 5.9 + i * 0.6, 0.9]);
        blade.rotation.x = side * 0.62;
        blade.rotation.z = 0.48;
        glow(crown, sphere, 0xff5c2b, 0.78, [7.2 - i * 3.55, 0.45, side * 5.05]).scale.set(1.25, 0.25, 0.4);
      }
    }
    root.add(crown);
  }
  return { root, jaw, tail, fin, lure, light, detection, weakSpotHalo, skin, eyes, crown };
}

function createDontLookEye(scene: THREE.Scene) {
  const root = new THREE.Group();
  const sclera = new THREE.Mesh(
    new THREE.SphereGeometry(5.6, 20, 16),
    new THREE.MeshStandardMaterial({ color: 0x1b0b12, roughness: 0.25, metalness: 0.15 }),
  );
  const iris = new THREE.Mesh(
    new THREE.SphereGeometry(3.2, 18, 14),
    new THREE.MeshBasicMaterial({ color: 0xff6b2c }),
  );
  iris.position.set(0, 0, 3.1);
  const pupil = new THREE.Mesh(
    new THREE.BoxGeometry(0.65, 4.9, 1.2),
    new THREE.MeshBasicMaterial({ color: 0x040204 }),
  );
  pupil.position.set(0, 0, 5.8);
  const glow = new THREE.PointLight(0xff4e1f, 95, 48, 1.5);
  glow.position.set(0, 0, 8);
  root.add(sclera, iris, pupil, glow);
  root.visible = false;
  scene.add(root);
  return { root };
}

function createPhantomSilhouette(scene: THREE.Scene) {
  const root = new THREE.Group();
  root.visible = false;
  scene.add(root);
  const mat = new THREE.MeshBasicMaterial({ color: 0x020608, transparent: true, opacity: 0.88, depthWrite: false, side: THREE.DoubleSide });
  const body = new THREE.Shape();
  body.moveTo(-34, 0);
  body.quadraticCurveTo(-10, 15, 26, 6);
  body.lineTo(38, 0);
  body.lineTo(24, -7);
  body.quadraticCurveTo(-8, -13, -34, 0);
  const mesh = solid(root, new THREE.ShapeGeometry(body), mat);
  mesh.rotation.y = Math.PI / 2;
  const tailFin = new THREE.Shape();
  tailFin.moveTo(0, 0);
  tailFin.lineTo(-14, 18).lineTo(-8, 0).lineTo(-14, -18).closePath();
  const tail = solid(root, new THREE.ShapeGeometry(tailFin), mat, [0, 0, -34]);
  tail.rotation.y = Math.PI / 2;
  return { root, mat };
}

interface MineVisual { root: THREE.Group; led: GlowMesh; detection: GlowMesh }
interface BeaconVisual { root: THREE.Group; lamp: GlowMesh }
interface GateVisual {
  blades: { mesh: THREE.Mesh; angle: number }[];
  ring: GlowMesh;
  segments: GlowMesh[];
  guides: GlowMesh[];
  opening: number;
}
interface CacheVisual { root: THREE.Group; crystal: THREE.Mesh; rings: [GlowMesh, GlowMesh] }
interface TorpedoVisual { root: THREE.Group; wake: GlowMesh }
interface FlareVisual { root: THREE.Group; core: GlowMesh; halo: GlowMesh; light: THREE.PointLight }
interface ExplosionVisual { root: THREE.Group; ring: GlowMesh; core: GlowMesh; shards: GlowMesh[]; dirs: XYZ[] }

function bioLockIris(root: THREE.Group, gate: ListeningGate, steel: THREE.MeshStandardMaterial, levelId?: LevelId): GateVisual {
  root.name = `Bio-Lock Iris ${gate.id}`;
  const { minY, maxY } = canyonBoundsAt(gate.x, levelId);
  const r = gate.apertureRadius;
  const wall = new THREE.Shape();
  wall.moveTo(gate.apertureY - maxY, FLOOR - 4 - gate.apertureZ);
  wall.lineTo(gate.apertureY - minY, FLOOR - 4 - gate.apertureZ);
  wall.lineTo(gate.apertureY - minY, MAX_ALTITUDE + 16 - gate.apertureZ);
  wall.lineTo(gate.apertureY - maxY, MAX_ALTITUDE + 16 - gate.apertureZ);
  wall.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, r, 0, TAU, true);
  wall.holes.push(hole);
  const slab = solid(root, new THREE.ExtrudeGeometry(wall, { depth: 7, bevelEnabled: false, curveSegments: 24 }), steel, [-3.5, 0, 0]);
  slab.rotation.y = Math.PI / 2;

  const ribMaterial = new THREE.MeshStandardMaterial({ color: 0x4c605d, roughness: 0.45, metalness: 0.64, emissive: 0x18302d });
  const ribGeometry = new THREE.BoxGeometry(2.5, 61, 2.3);
  const boltGeometry = new THREE.CylinderGeometry(0.82, 0.96, 0.8, 6);
  for (const side of [-1, 1]) {
    solid(root, ribGeometry, ribMaterial, [-4, 5, side * (r + 10)]);
    for (const height of [-14, 14]) {
      solid(root, boltGeometry, ribMaterial, [-5.4, height, side * (r + 5)]).rotation.z = Math.PI / 2;
    }
  }

  const bezel = solid(root, new THREE.TorusGeometry(r + 1.4, 1.4, 8, 48), steel, [-4.2, 0, 0]);
  bezel.rotation.y = Math.PI / 2;
  const ring = glow(root, new THREE.TorusGeometry(r + 0.45, 0.62, 6, 48), RED, 1, [-5.2, 0, 0]);
  ring.name = '40m circular aperture';
  ring.rotation.y = Math.PI / 2;
  const segments = Array.from({ length: 16 }, (_, index) => {
    const segment = glow(root, new THREE.RingGeometry(r + 2.45, r + 3.25, 4, 1, index * TAU / 16, TAU / 19),
      AMBER, 1, [-5.3, 0, 0]);
    segment.rotation.y = -Math.PI / 2;
    segment.visible = false;
    return segment;
  });

  const panel = new THREE.Shape();
  const bladeCount = 8;
  const halfAngle = TAU / (2 * bladeCount) - 0.013;
  panel.moveTo(r * 0.08, 0);
  panel.lineTo(r * Math.cos(-halfAngle), r * Math.sin(-halfAngle));
  panel.absarc(0, 0, r, -halfAngle, halfAngle, false);
  panel.closePath();
  const bladeGeometry = new THREE.ExtrudeGeometry(panel, { depth: 1.8, bevelEnabled: false, curveSegments: 8 });
  const bladeMaterial = new THREE.MeshStandardMaterial({
    color: 0x425d5e, roughness: 0.42, metalness: 0.48, emissive: 0x172221,
  });
  const blades = Array.from({ length: bladeCount }, (_, index) => {
    const angle = index * TAU / bladeCount;
    const mesh = solid(root, bladeGeometry, bladeMaterial, [0, 0, 0]);
    mesh.rotation.set(0, Math.PI / 2, angle);
    return { mesh, angle };
  });
  const guides: GlowMesh[] = [];
  const chevronStroke = new THREE.BoxGeometry(12, 0.35, 0.7);
  for (const distance of [-16, -29, -42]) {
    for (const side of [-1, 1]) {
      const chevron = glow(root, chevronStroke, AMBER, 0.8,
        [distance, FLOOR + 1 - gate.apertureZ, side * 3.35]);
      chevron.rotation.y = side * 0.58;
      guides.push(chevron);
    }
  }
  return { blades, ring, segments, guides, opening: 0 };
}

function worldObjects(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry, basalt: ProceduralTextureSet, hullTex: ProceduralTextureSet, levelId?: LevelId) {
  const layout = createWorldFeatures(levelId);
  const bio = createBiometricWorld(levelId);
  const mines = new Map<string, MineVisual>();
  const supplies = new Map<string, BeaconVisual>();
  const checkpoints = new Map<string, BeaconVisual>();
  const steel = new THREE.MeshStandardMaterial({ color: 0x293b36, roughness: 0.55, metalness: 0.62, emissive: 0x131817 });
  const spikes = new THREE.ConeGeometry(0.75, 4.3, 5);
  const cableInk = new THREE.LineBasicMaterial({ color: 0x9d736b, transparent: true, opacity: 0.58 });
  const spikePlacement = new THREE.Object3D();
  const direction = new THREE.Vector3();
  const rootFor = (point: Point & { z?: number }) => {
    const root = new THREE.Group();
    root.position.set(...toWorldPosition(point));
    scene.add(root);
    return root;
  };
  for (const mine of layout.mines) {
    const root = rootFor(mine);
    root.name = `Depth-layered mine ${mine.id}`;
    solid(root, sphere, steel, [0, 0, 0], [4, 3.8, 4]);
    const cable = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, FLOOR - mine.z, 0), new THREE.Vector3(0, -3, 0)]);
    root.add(new THREE.Line(cable, cableInk));
    const barbs = new THREE.InstancedMesh(spikes, steel, 10);
    for (let i = 0; i < barbs.count; i += 1) {
      const y = 1 - 2 * (i + 0.5) / barbs.count;
      const radius = Math.sqrt(1 - y * y);
      const azimuth = i * 2.39996;
      direction.set(Math.cos(azimuth) * radius, y, Math.sin(azimuth) * radius);
      spikePlacement.position.copy(direction).multiplyScalar(4.8);
      spikePlacement.quaternion.setFromUnitVectors(UP, direction);
      spikePlacement.updateMatrix();
      barbs.setMatrixAt(i, spikePlacement.matrix);
    }
    root.add(barbs);
    const led = glow(root, sphere, 0xff4a4a, 0.8, [-3.65, 1.2, 0]);
    led.scale.setScalar(0.82);
    const detection = flatRing(root, ring, RED, 0.16, [0, -1, 0]);
    detection.scale.setScalar(mine.radius);
    mines.set(mine.id, { root, led, detection });
  }
  for (const supply of layout.supplyBeacons) {
    const root = rootFor(supply);
    root.name = `Supply & O₂ Beacon ${supply.id}`;
    solid(root, new THREE.BoxGeometry(8, 6, 8), steel);
    for (const side of [-1, 1]) {
      glow(root, new THREE.BoxGeometry(0.2, 3.5, 0.5), CYAN, 1, [side * 4.1, 0, 0]);
      glow(root, new THREE.BoxGeometry(0.2, 0.5, 3.5), CYAN, 1, [side * 4.1, 0, 0]);
    }
    flatRing(root, ring, CYAN, 0.63, [0, -3, 0]).scale.setScalar(8.5);
    const lamp = glow(root, sphere, CYAN, 0.9, [0, 4.2, 0]);
    lamp.scale.setScalar(1.65);
    supplies.set(supply.id, { root, lamp });
  }
  for (const buoy of layout.checkpointBuoys) {
    const root = rootFor(buoy);
    root.name = `Checkpoint Buoy ${buoy.id}`;
    solid(root, new THREE.CylinderGeometry(0.8, 1.8, 25, 8), steel, [0, -11, 0]);
    solid(root, new THREE.OctahedronGeometry(4.1), steel, [0, 4, 0]);
    const lamp = glow(root, new THREE.TorusGeometry(4.9, 0.55, 6, 24), GOLD, 1, [0, 4, 0]);
    lamp.rotation.y = Math.PI / 2;
    const collar = glow(root, new THREE.TorusGeometry(3.2, 0.3, 6, 16), GOLD, 0.8, [0, -4, 0]);
    collar.rotation.x = Math.PI / 2;
    checkpoints.set(buoy.id, { root, lamp });
  }
  if (!levelId) legacyObstacles(layout.rockPillars, rootFor, sphere, basalt, hullTex);

  const gates = new Map<string, GateVisual>();
  const pylonMat = new THREE.MeshStandardMaterial({
    color: 0x263f3d,
    map: hullTex.map,
    bumpMap: hullTex.bumpMap,
    bumpScale: 1.0,
    metalness: 0.78,
    roughness: 0.34,
    emissive: 0x0c1e1d,
  });
  for (const gate of bio.listeningGates) {
    const root = rootFor({ x: gate.x, y: gate.apertureY, z: gate.apertureZ });
    gates.set(gate.id, bioLockIris(root, gate, pylonMat, levelId));
  }
  const caches = new Map<string, CacheVisual>();
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0xc97cff,
    emissive: 0xa04dff,
    emissiveIntensity: 0.95,
    metalness: 0.25,
    roughness: 0.12,
  });
  for (const cache of bio.resonanceCaches) {
    const root = rootFor(cache);
    const crystal = solid(root, new THREE.OctahedronGeometry(4.8, 0), crystalMat, [0, 2, 0]);
    const r1 = glow(root, new THREE.TorusGeometry(8.2, 0.32, 6, 28), 0xe2a8ff, 0.78, [0, 2, 0]);
    const r2 = glow(root, new THREE.TorusGeometry(11.4, 0.24, 6, 28), AMBER, 0.65, [0, 2, 0]);
    r2.rotation.x = Math.PI / 2;
    caches.set(cache.id, { root, crystal, rings: [r1, r2] });
  }
  return { mines, supplies, checkpoints, gates, caches };
}

function legacyObstacles(
  pillars: readonly RockPillar[], rootFor: (point: Point) => THREE.Group, sphere: THREE.SphereGeometry,
  basalt: ProceduralTextureSet, hullTex: ProceduralTextureSet,
) {
  const pillarRockMat = new THREE.MeshStandardMaterial({
    color: 0x203a38,
    emissive: 0x091a1c,
    map: basalt.map,
    bumpMap: basalt.bumpMap,
    bumpScale: 2.8,
    roughness: 0.88,
    metalness: 0.08,
  });
  const wreckHullMat = new THREE.MeshStandardMaterial({
    color: 0x453226,
    emissive: 0x1a0e07,
    map: hullTex.map,
    bumpMap: hullTex.bumpMap,
    bumpScale: 1.4,
    metalness: 0.72,
    roughness: 0.56,
  });
  for (const pillar of pillars) {
    const root = rootFor({ x: pillar.x, y: pillar.y });
    if (pillar.kind === 'SPIRE') {
      const h = 76;
      const body = solid(root, new THREE.CylinderGeometry(pillar.radius * 0.52, pillar.radius * 1.04, h, 9, 3), pillarRockMat, [0, FLOOR + h * 0.5 - 2, 0]);
      body.rotation.y = seed(pillar.x) * TAU;
      const cap = solid(root, new THREE.DodecahedronGeometry(pillar.radius * 0.62, 0), pillarRockMat, [0, FLOOR + h - 4, 0]);
      cap.scale.set(1, 1.35, 1);
      // Bioluminescent mineral vein rings on spire
      const vein = glow(root, new THREE.TorusGeometry(pillar.radius * 0.74, 0.42, 6, 18), sectorAt(pillar.x) === 3 ? RED : CYAN, 0.72, [0, -2, 0]);
      vein.rotation.x = Math.PI / 2;
    } else if (pillar.kind === 'ARCH') {
      const span = pillar.radius + 9;
      const z = pillar.z ?? ARCH_ALTITUDE;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, FLOOR - 2, -span),
        new THREE.Vector3(0, z - 2, -span * 0.8),
        new THREE.Vector3(0, z, 0),
        new THREE.Vector3(0, z - 2, span * 0.8),
        new THREE.Vector3(0, FLOOR - 2, span),
      ]);
      solid(root, new THREE.TubeGeometry(curve, 18, ARCH_HALF_HEIGHT, 7, false), pillarRockMat);
      glow(root, sphere, CYAN, 0.75, [-6, z - ARCH_HALF_HEIGHT + 1, 0]).scale.setScalar(1.8);
    } else {
      // WRECK_HULL: tilted sunken steel freighter bow & ribs
      const hullBox = solid(root, new THREE.BoxGeometry(pillar.radius * 1.75, 28, pillar.radius * 1.25), wreckHullMat, [0, FLOOR + 13, 0]);
      hullBox.rotation.set(0.18, seed(pillar.x) * 0.9 - 0.45, -0.22);
      const mast = solid(root, new THREE.CylinderGeometry(0.9, 1.5, 42, 6), wreckHullMat, [4, FLOOR + 24, 0]);
      mast.rotation.z = -0.35;
      glow(root, sphere, AMBER, 0.92, [10, FLOOR + 41, 0]).scale.setScalar(1.1);
    }
  }

}

function createCombatPools(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry) {
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xc29c52, metalness: 0.82, roughness: 0.25, emissive: 0x3b2a08 });
  const bodyGeo = new THREE.CylinderGeometry(0.75, 0.9, 5.2, 8);
  const wakeGeo = new THREE.ConeGeometry(1.4, 8, 10, 1, true);
  const torpedoes: TorpedoVisual[] = Array.from({ length: 6 }, () => {
    const root = new THREE.Group();
    root.visible = false;
    scene.add(root);
    const body = solid(root, bodyGeo, brassMat);
    body.rotation.z = Math.PI / 2;
    glow(root, sphere, MINT, 0.95, [2.7, 0, 0]).scale.setScalar(0.95);
    const wake = glow(root, wakeGeo, CYAN, 0.55, [-6.2, 0, 0]);
    wake.rotation.z = Math.PI / 2;
    wake.material.side = THREE.DoubleSide;
    return { root, wake };
  });

  const flares: FlareVisual[] = Array.from({ length: 4 }, () => {
    const root = new THREE.Group();
    root.visible = false;
    scene.add(root);
    const core = glow(root, sphere, 0xd4ffff, 0.98);
    core.scale.setScalar(1.9);
    const halo = glow(root, sphere, CYAN, 0.38);
    halo.scale.setScalar(5.8);
    const light = pointLight(root, CYAN, 520, 175, [0, 2, 0]);
    return { root, core, halo, light };
  });

  const shardGeo = new THREE.BoxGeometry(1.2, 0.7, 0.7);
  const explosions: ExplosionVisual[] = Array.from({ length: 6 }, () => {
    const root = new THREE.Group();
    root.visible = false;
    scene.add(root);
    const shockRing = flatRing(root, ring, AMBER, 0.85);
    const core = glow(root, sphere, 0xfff3c4, 0.9);
    const dirs: XYZ[] = [];
    const shards = Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * TAU;
      dirs.push([Math.cos(a), (i % 3 - 1) * 0.45, Math.sin(a)]);
      return glow(root, shardGeo, i % 2 === 0 ? AMBER : CYAN, 0.85);
    });
    return { root, ring: shockRing, core, shards, dirs };
  });
  return { torpedoes, flares, explosions };
}

function particles(scene: THREE.Scene, levelId?: LevelId) {
  const count = levelId === 1 ? 840 : levelId === 2 ? 550 : levelId === 3 ? 420 : 650;
  const [r, g, b] = levelId === 1 ? [0.96, 0.69, 0.25] : levelId === 2 ? [0.43, 0.56, 0.58]
    : levelId === 3 ? [0.92, 0.27, 0.12] : [0.2, 0.93, 0.9];
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  const offsets = new Float32Array(count * 3);
  const colors: number[] = [];
  for (let i = 0; i < count; i += 1) {
    offsets.set([seed(i * 3) * 360, seed(i * 3 + 1) * 120, seed(i * 3 + 2) * 260], i * 3);
    const bright = seed(i + 182) * 0.66 + 0.34;
    colors.push(r * bright, g * bright, b * bright * (i % 4 ? 0.9 : 1));
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const pixels = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      pixels.set([255, 255, 255, 255 * Math.max(0, 1 - Math.hypot(x - 7.5, y - 7.5) / 7.5) ** 1.6], (y * 16 + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(pixels, 16, 16);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const snow = new THREE.Points(geometry, new THREE.PointsMaterial({
    map: texture, size: levelId === 2 ? 2.8 : levelId === 1 ? 1.16 : 0.92, transparent: true,
    opacity: levelId === 2 ? 0.39 : 0.8, depthWrite: false, vertexColors: true,
    blending: THREE.AdditiveBlending,
  }));
  snow.name = levelId === 1 ? 'Golden Plankton' : levelId === 2 ? 'Drifting Silt' : levelId === 3 ? 'Caldera Embers' : 'Marine Snow';
  snow.frustumCulled = false;
  scene.add(snow);
  return { positions, offsets };
}

function wrap(value: number, span: number, origin: number) {
  return ((value - origin) % span + span) % span + origin;
}

export class AutoResolutionScaler {
  private emaMs = 16;
  private overBudgetMs = 0;
  private underBudgetMs = 0;
  private scale = 1;
  private readonly steps = [1, 0.85, 0.72, 0.6];
  private stepIdx = 0;

  getScale(): number { return this.scale; }

  recordFrameMs(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 500) return false;
    this.emaMs = this.emaMs * 0.88 + frameMs * 0.12;
    if (this.emaMs > 22) {
      this.overBudgetMs += frameMs;
      this.underBudgetMs = 0;
      if (this.overBudgetMs >= 1200 && this.stepIdx < this.steps.length - 1) {
        this.stepIdx += 1;
        this.scale = this.steps[this.stepIdx]!;
        this.overBudgetMs = 0;
        return true;
      }
    } else if (this.emaMs < 14) {
      this.underBudgetMs += frameMs;
      this.overBudgetMs = 0;
      if (this.underBudgetMs >= 3000 && this.stepIdx > 0) {
        this.stepIdx -= 1;
        this.scale = this.steps[this.stepIdx]!;
        this.underBudgetMs = 0;
        return true;
      }
    } else {
      this.overBudgetMs = Math.max(0, this.overBudgetMs - frameMs * 0.5);
    }
    return false;
  }
}

export class AbyssalScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly bloomGov = new BloomPerformanceGovernor();
  private readonly resScaler = new AutoResolutionScaler();
  private baseDpr = 1;
  private readonly basaltTextures: ProceduralTextureSet;
  private readonly hullTextures: ProceduralTextureSet;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(62, 1, 0.35, 1600);
  private readonly cameraTarget = new THREE.Vector3();
  private readonly nextPosition = new THREE.Vector3();
  private readonly nextTarget = new THREE.Vector3();
  private readonly fog = new THREE.FogExp2(SEA, 0.0046);
  private readonly bgColor = new THREE.Color(SEA);
  private readonly hemi: THREE.HemisphereLight;
  private readonly environment: ReturnType<typeof buildLevelEnvironment> | null;
  private readonly cockpitLight: THREE.PointLight | null;
  private readonly trenchParts: ReturnType<typeof trench>;
  private readonly marineLife: MarineLifeSystem;
  private readonly airlock: ReturnType<typeof extraction>;
  private readonly sub: ReturnType<typeof submarine>;
  private readonly predator: ReturnType<typeof leviathan>;
  private readonly searchlight: THREE.Mesh<THREE.ConeGeometry, ReturnType<typeof createVolumetricBeamMaterial>>;
  private readonly phantom: ReturnType<typeof createPhantomSilhouette>;
  private readonly dontLookEye: ReturnType<typeof createDontLookEye>;
  private readonly features: ReturnType<typeof worldObjects>;
  private readonly combat: ReturnType<typeof createCombatPools>;
  private readonly snow: ReturnType<typeof particles>;
  private readonly pulse: THREE.Group;
  private readonly pulseRing: GlowMesh;
  private readonly pulseShell: GlowMesh;
  private readonly echo: THREE.Group;
  private readonly echoOrb: GlowMesh;
  private readonly echoRings: [GlowMesh, GlowMesh];
  private mode: CameraMode = 'chase';
  private frameAt: number | null = null;
  private pingEnd = 0;
  private lastDiveMs = 0;
  private pixelRatio: number;
  private disposed = false;

  constructor({ canvas, width, height, dpr = globalThis.devicePixelRatio || 1, levelId }: AbyssalSceneOptions) {
    scheduleContextRelease(canvas, null);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', alpha: false });
    this.baseDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 1.25) : 1;
    this.pixelRatio = this.baseDpr;
    try {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.scene.background = this.bgColor;
      this.scene.fog = this.fog;
      const sphere = new THREE.SphereGeometry(1, 24, 14);
      const ring = new THREE.TorusGeometry(1, 0.014, 6, 48);
      this.basaltTextures = createBasaltTextureSet(levelId);
      this.hullTextures = createHullMetalTextureSet();
      this.environment = levelId ? buildLevelEnvironment(this.scene, levelId, this.basaltTextures) : null;
      const theme = this.environment?.theme;
      this.renderer.toneMappingExposure = theme?.exposure ?? 1.15;
      this.hemi = this.environment?.hemi ?? new THREE.HemisphereLight(BIOMES[1].ambientSkyHex, BIOMES[1].ambientGroundHex, 1.65);
      if (theme) {
        this.bgColor.setHex(theme.palette.fogHex);
        this.fog.color.setHex(theme.palette.fogHex);
        this.fog.density = theme.density;
      } else {
        this.scene.add(this.hemi);
        const fill = new THREE.DirectionalLight(0x74e8d8, 0.95);
        fill.position.set(-24, 68, 26);
        const rim = new THREE.DirectionalLight(0x286884, 0.42);
        rim.position.set(40, 28, -45);
        this.scene.add(fill, rim);
      }
      this.trenchParts = trench(this.scene, sphere, this.basaltTextures, levelId, theme?.palette);
      this.marineLife = new MarineLifeSystem(this.scene, levelId);
      this.airlock = extraction(this.scene, canyonLength(levelId));
      this.sub = submarine(this.scene, sphere, ring, this.hullTextures);
      this.predator = leviathan(this.scene, sphere, ring, levelId === 3);
      this.cockpitLight = levelId === 3 ? pointLight(this.sub.root, 0xff391b, 0, 82, [19, 2, 0]) : null;
      const cone = new THREE.ConeGeometry(1, 1, 28, 1, true);
      cone.translate(0, -0.5, 0);
      cone.rotateZ(Math.PI / 2);
      this.searchlight = new THREE.Mesh(cone, createVolumetricBeamMaterial(0xffc477, 0.65));
      this.searchlight.name = 'Predator Sonar Searchlight';
      this.searchlight.visible = false;
      this.scene.add(this.searchlight);
      this.phantom = createPhantomSilhouette(this.scene);
      this.dontLookEye = createDontLookEye(this.scene);
      this.features = worldObjects(this.scene, sphere, ring, this.basaltTextures, this.hullTextures, levelId);
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2))), 0.34, 0.32, 0.88);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.combat = createCombatPools(this.scene, sphere, ring);
      this.snow = particles(this.scene, levelId);
      this.pulse = new THREE.Group();
      this.pulse.visible = false;
      this.scene.add(this.pulse);
      this.pulseRing = flatRing(this.pulse, new THREE.TorusGeometry(1, 0.004, 6, 64), MINT, 0.68, [0, -3, 0]);
      this.pulseShell = glow(this.pulse, new THREE.TorusGeometry(1, 0.012, 8, 64), CYAN, 0.42);
      this.pulseShell.rotation.x = -Math.PI / 2;
      this.pulseShell.position.y = 1.5;
      this.echo = new THREE.Group();
      this.echo.visible = false;
      this.scene.add(this.echo);
      this.echoOrb = glow(this.echo, sphere, AMBER, 0.85);
      this.echoRings = [flatRing(this.echo, ring, AMBER, 0.65), flatRing(this.echo, ring, AMBER, 0.4)];
      this.resize(width, height, dpr);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  resize(width: number, height: number, dpr = this.pixelRatio): void {
    if (this.disposed || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    this.baseDpr = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 1.25) : 1;
    this.pixelRatio = Math.max(0.5, this.baseDpr * this.resScaler.getScale());
    if (this.renderer.getPixelRatio() !== this.pixelRatio) this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.composer?.setPixelRatio(this.pixelRatio);
    this.composer?.setSize(width, height);
    this.bloomPass?.resolution.set(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setCameraMode(mode: CameraMode): void {
    this.mode = mode;
    this.sub.hull.visible = mode === 'chase';
  }

  render({ dive, timeMs, deltaBpm, frame: { pulseBpm } }: ConsoleFrame, reducedMotion: boolean, scare?: ScareVisualState): void {
    if (this.disposed) return;
    const now = performance.now();
    const dt = this.frameAt === null ? 0 : clamp((now - this.frameAt) / 1000, 0, 0.08);
    const restart = dive.elapsedMs < this.lastDiveMs;
    const snap = this.frameAt === null || restart || Math.abs(this.sub.root.position.x - dive.player.x) > 160;
    this.frameAt = now;
    this.lastDiveMs = dive.elapsedMs;
    const damping = snap || reducedMotion ? 1 : 1 - Math.exp(-dt * 12);
    const t = reducedMotion ? 0 : timeMs / 1000;
    const progress = sonarWaveProgress(dive.elapsedMs, dive.pingUntilMs);
    const scan = progress === null ? 0 : 1 - progress;
    const blackout = dive.blackout;
    const deepReveal = blackout?.reveal === 'DEEP_ECHO';
    const deepEchoActive = dive.deepEchoUntilMs > dive.elapsedMs;

    const legacyProgressX = dive.player.x * 3000 / dive.lengthM;
    const theme = this.environment?.theme;
    const biome = theme?.palette ?? sectorBiomePalette(legacyProgressX);
    const fogHex = blackout ? dive.levelId === 3 ? 0x130407 : 0x06090d : biome.fogHex;
    const baseDensity = theme?.density ?? sectorFogDensity(dive.sector);
    const density = blackout ? Math.max(baseDensity, 0.84 / blackout.sightRange) : baseDensity;
    this.bgColor.setHex(fogHex);
    this.fog.color.setHex(fogHex);
    this.fog.density = lerp(this.fog.density, density, Math.max(0.12, damping));
    this.hemi.intensity = (theme?.ambient ?? 1.65) * (blackout && !deepReveal ? 0.43 : 1);
    this.hemi.color.setHex(biome.ambientSkyHex);
    this.hemi.groundColor.setHex(biome.ambientGroundHex);
    this.trenchParts.rock.color.setHex(biome.rockHex);
    this.trenchParts.rock.emissive.setHex(biome.rockEmissiveHex);
    this.trenchParts.wire.color.setHex(deepEchoActive ? CYAN : biome.wireHex);
    this.trenchParts.wire.opacity = deepReveal ? 0.26 + 0.32 * scan : 0.16 * scan;
    this.trenchParts.floorMaterial.uniforms.uTime.value = t;
    this.trenchParts.floorMaterial.uniforms.uSectorMix.value = clamp(legacyProgressX / 1000, 0, 2);
    this.trenchParts.floorMaterial.uniforms.uFogColor.value.setHex(fogHex);
    this.trenchParts.floorMaterial.uniforms.uFogDensity.value = this.fog.density;
    this.trenchParts.floorMaterial.uniforms.uSubPos.value.set(...toWorldPosition(dive.player));
    this.trenchParts.floorMaterial.uniforms.uScanStrength.value = deepReveal ? Math.max(0.5, scan) : scan;
    if (this.trenchParts.godRayMat) this.trenchParts.godRayMat.uniforms.uTime.value = t;
    for (let i = 0; i < this.trenchParts.magmaFissures.length; i += 1) {
      this.trenchParts.magmaFissures[i]!.material.opacity = 0.5 + 0.3 * Math.sin(t * 2.8 + i);
    }

    this.airlock.halo.rotation.x = t * 0.52;
    this.airlock.innerIris.rotation.x = -t * 0.78;
    const brownout = scare?.brownoutFactor ?? 1;
    this.environment?.update(t, reducedMotion);
    if (this.cockpitLight) {
      const agitation = clamp((deltaBpm ?? 0) / 16, 0, 1);
      const phase = 0.5 + 0.5 * Math.cos(t * TAU * clamp((pulseBpm ?? 70) / 60, 0.65, 2.8));
      const beat = reducedMotion ? 0.48 : phase ** 4;
      this.cockpitLight.intensity = (this.mode === 'cockpit' ? 1 : 0.43) * (120 + (270 + 460 * agitation) * beat);
    }
    const pingFired = progress !== null && (this.pingEnd !== dive.pingUntilMs || restart);
    this.marineLife.update(timeMs / 1000, dive.player, dive.boosting, pingFired, reducedMotion, brownout > 0.4);
    this.updateSubmarine(dive, t, damping, dt, reducedMotion, brownout);
    this.updatePredator(dive, t, damping, scan, snap);
    this.updateFeatures(dive, t, scan, damping);
    this.updateCombat(dive, t);
    this.updatePhantom(dive.player, scare?.silhouetteProgress ?? null);
    this.updateDontLookEye(dive, t, reducedMotion);
    this.updateSnow(dive.player, t, dive.levelId);

    if (progress !== null) {
      if (pingFired) this.pulse.position.copy(this.sub.root.position);
      this.pingEnd = dive.pingUntilMs;
      const maxRange = deepEchoActive ? 620 : 380;
      const range = reducedMotion ? 170 : lerp(15, maxRange, progress);
      this.pulseRing.material.color.setHex(deepEchoActive ? CYAN : MINT);
      this.pulseShell.material.color.setHex(deepEchoActive ? CYAN : MINT);
      this.pulseRing.scale.setScalar(range);
      this.pulseShell.scale.setScalar(range);
      this.pulseRing.material.opacity = (0.67 - 0.58 * progress) * (reducedMotion ? 0.62 : 1);
      this.pulseShell.visible = !reducedMotion;
      this.pulseShell.material.opacity = 0.34 * scan;
    } else this.pingEnd = 0;
    this.pulse.visible = progress !== null;

    const echo = dive.echo;
    this.echo.visible = !!echo && echo.expiresMs > dive.elapsedMs;
    if (echo && this.echo.visible) {
      this.echo.position.set(...toWorldPosition(echo));
      const age = clamp((5000 + dive.elapsedMs - echo.expiresMs) / 5000, 0, 1);
      this.echoOrb.scale.setScalar(3 + (reducedMotion ? 0 : 0.65 * Math.sin(age * TAU * 5)));
      this.echoOrb.material.opacity = 0.86 * (1 - age * 0.65);
      this.echoRings.forEach((ring, i) => {
        const phase = reducedMotion ? 0.22 + i * 0.4 : (age * 3 + i * 0.5) % 1;
        ring.scale.setScalar(4 + phase * 41);
        ring.material.opacity = (1 - phase) * (1 - age * 0.7) * 0.57;
      });
    }

    // Boost FOV warp
    const targetFov = boostFov(dive.boosting, reducedMotion);
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = lerp(this.camera.fov, targetFov, damping);
      this.camera.updateProjectionMatrix();
    }

    const pose = cameraPose(dive.player, this.mode, dive.pitchRad);
    this.nextPosition.set(...pose.position);
    this.nextTarget.set(...pose.target);
    const hullShake = reducedMotion ? 0 : clamp((dive.hullFlashUntilMs - dive.elapsedMs) / 1200, 0, 1) ** 2;
    const scareShake = reducedMotion ? 0 : (scare?.shakeIntensity ?? 0);
    const shake = Math.max(hullShake, scareShake);
    if (shake > 0) {
      this.nextPosition.y += shake * 2.1 * Math.sin(t * 58);
      this.nextPosition.z += shake * 2.3 * Math.cos(t * 42);
    }
    this.camera.position.lerp(this.nextPosition, damping);
    this.cameraTarget.lerp(this.nextTarget, damping);
    this.camera.lookAt(this.cameraTarget);
    if (dt > 0) {
      const frameMs = dt * 1000;
      this.bloomGov.recordFrameMs(frameMs);
      if (this.resScaler.recordFrameMs(frameMs)) {
        const nextPr = Math.max(0.5, this.baseDpr * this.resScaler.getScale());
        if (Math.abs(nextPr - this.pixelRatio) > 0.01) {
          this.pixelRatio = nextPr;
          this.renderer.setPixelRatio(nextPr);
          this.composer?.setPixelRatio(nextPr);
        }
      }
    }
    if (this.bloomGov.shouldUseBloom(reducedMotion)) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private updateSubmarine(
    dive: ConsoleFrame['dive'],
    t: number,
    damping: number,
    dt: number,
    reduced: boolean,
    brownoutFactor: number,
  ) {
    const { root, hull, rotor, aura, exhaust, propBubbles, strobe, headlights, headlamps, bowLight, beams, beamMat } = this.sub;
    root.position.set(...toWorldPosition(dive.player));
    hull.rotation.x = lerp(hull.rotation.x, reduced ? 0 : -dive.bankRad, damping);
    hull.rotation.y = lerp(hull.rotation.y, reduced ? 0 : -dive.headingRad * 0.45, damping);
    hull.rotation.z = lerp(hull.rotation.z, dive.pitchRad + (reduced ? 0 : dive.depthTrim * 0.08), damping);
    const speed = Math.hypot(dive.velocity.x, dive.velocity.y);
    rotor.rotation.x = reduced ? 0 : (rotor.rotation.x + dt * (3 + speed * 0.25 + (dive.boosting ? 18 : 0))) % TAU;
    strobe.material.opacity = 0.44 + 0.48 * (0.5 + Math.sin(t * 4.7) * 0.5);
    exhaust.material.color.setHex(dive.boosting ? AMBER : CYAN);
    exhaust.material.opacity = dive.boosting ? 0.51 + 0.1 * Math.sin(t * 23) : 0.1 + speed / 720;
    exhaust.scale.y = dive.boosting ? 1.55 : 0.7;

    const headlightFactor = dive.floodlightsOn ? brownoutFactor : 0;
    const scaledIntensity = headlightIntensity(BASE_HEADLIGHT_INTENSITY, headlightFactor);
    for (const light of headlights) light.intensity = dive.floodlightsOn ? scaledIntensity : 0;
    for (const lamp of headlamps) lamp.visible = dive.floodlightsOn;
    for (const beam of beams) beam.visible = dive.floodlightsOn;
    bowLight.intensity = dive.floodlightsOn ? 55 : 0;
    strobe.visible = dive.floodlightsOn;
    beamMat.uniforms.uTime.value = t;
    beamMat.uniforms.uOpacity.value = 0.18 * clamp(headlightFactor, 0.15, 1);
    beamMat.uniforms.uColor.value.setHex(dive.silentBallastActive ? 0x52ffcf : 0x7efcf0);

    const speedNorm = clamp(speed / MOVE_PER_SECOND, 0, 1.65);
    propBubbles.forEach((b, i) => {
      b.visible = !reduced && speedNorm > 0.08;
      if (!b.visible) return;
      const phase = (t * (1.2 + speedNorm * 1.4) + i / propBubbles.length) % 1;
      b.position.set(-13 - phase * (12 + speedNorm * 14), Math.sin(t * 5 + i * 2) * 1.4 * phase, Math.cos(t * 4 + i * 3) * 1.8 * phase);
      b.scale.setScalar(0.35 + phase * (dive.boosting ? 1.15 : 0.7));
      b.material.color.setHex(dive.boosting ? AMBER : CYAN);
      b.material.opacity = (1 - phase) * 0.5;
    });

    aura.scale.setScalar(Math.max(1, dive.ringR));
    aura.material.color.setHex(dive.cabinNoise || dive.ringR >= 135 ? RED : dive.boosting || dive.ringR >= 65 ? AMBER : MINT);
  }

  private updatePredator(dive: ConsoleFrame['dive'], t: number, damping: number, scan: number, snap: boolean) {
    const p = dive.predator;
    const { root, jaw, tail, fin, light, lure, detection, skin, eyes , weakSpotHalo } = this.predator;
    const apex = dive.levelId === 3 && dive.sector === 3;
    root.name = apex ? 'Apex Leviathan' : 'Leviathan';
    root.scale.setScalar(apex ? 1.62 : 1);
    this.predator.crown.visible = apex;
    let dx = p.x - root.position.x;
    let dz = p.y - root.position.z;
    const target = p.state === 'HUNT' ? dive.player : p.target;
    if (target) { dx = target.x - p.x; dz = target.y - p.y; }
    else if (snap || Math.abs(dx) > 120) { dx = Math.cos(dive.elapsedMs / 3500); dz = 0; }
    if (Math.hypot(dx, dz) > 0.01) {
      const yaw = -Math.atan2(dz, dx);
      const turn = Math.atan2(Math.sin(yaw - root.rotation.y), Math.cos(yaw - root.rotation.y));
      root.rotation.y += turn * damping;
    }
    root.position.set(...toWorldPosition(p, 1.1 * Math.sin(t * 1.8)));
    const sweep = p.searchlight;
    this.searchlight.visible = Boolean(sweep);
    if (sweep) {
      const radius = sweep.range * Math.tan(sweep.halfAngleRad);
      this.searchlight.position.set(p.x, sweep.altitude, p.y);
      this.searchlight.rotation.y = -sweep.headingRad;
      this.searchlight.scale.set(sweep.range, radius, radius);
      const { uColor, uOpacity, uTime } = this.searchlight.material.uniforms;
      uColor.value.setHex(sweep.contact === 'DETECTED' ? 0xff554d : 0xffc477);
      uOpacity.value = (sweep.contact === 'DETECTED' ? 0.88 : 0.68) * (this.environment ? 0.64 : 1);
      uTime.value = t;
    }
    const hunt = p.state === 'HUNT';
    const investigate = p.state === 'INVESTIGATE_ECHO';
    const stunned = dive.leviathanStunMs > 0;
    const dist = Math.hypot(p.x - dive.player.x, p.y - dive.player.y);
    const targetJaw = stunned ? -0.05 : hunt ? (dist < 95 ? -0.62 : -0.38) - 0.12 * Math.sin(t * 12) : -0.08 - 0.04 * Math.sin(t * 3);
    jaw.rotation.z = lerp(jaw.rotation.z, targetJaw, damping);

    if (stunned) {
      const flash = Math.sin(t * 28) > 0;
      skin.emissive.setHex(flash ? 0xff3030 : 0x5c111d);
      for (const eye of eyes) eye.material.color.setHex(flash ? 0xffffff : AMBER);
    } else {
      skin.emissive.setHex(hunt ? 0x3b0b18 : 0x240912);
      for (const eye of eyes) eye.material.color.setHex(hunt ? 0xff2222 : 0xff6b4a);
    }

    tail.rotation.y = Math.sin(t * (hunt ? 9 : 4.5)) * (hunt ? 0.54 : 0.32);
    fin.rotation.y = Math.sin(t * (hunt ? 9 : 4.5) - 0.9) * 0.22;
    const color = stunned ? CYAN : investigate ? AMBER : 0xff4a4a;
    lure.material.color.setHex(color);
    lure.material.opacity = hunt ? 0.76 + 0.22 * Math.sin(t * 11) : investigate ? 0.77 : 0.48;
    light.color.setHex(color);
    light.intensity = hunt ? 22 + 7 * Math.sin(t * 11) : investigate ? 10 : 2.6;
    detection.visible = scan > 0;
    detection.material.opacity = scan * 0.77;
    const deepEcho = dive.deepEchoUntilMs > dive.elapsedMs;
    weakSpotHalo.visible = deepEcho;
    if (deepEcho) {
      weakSpotHalo.rotation.x = t * 2.6;
      weakSpotHalo.scale.setScalar(1 + 0.14 * Math.sin(t * 9));
    }
  }

  private updateFeatures(dive: ConsoleFrame['dive'], t: number, scan: number, damping: number) {
    for (const mine of dive.mines) {
      const visual = this.features.mines.get(mine.id);
      if (!visual) continue;
      visual.root.visible = !mine.triggered;
      if (mine.triggered) continue;
      visual.root.position.set(...toWorldPosition(mine));
      visual.led.material.opacity = 0.55 + 0.33 * Math.sin(t * 6 + mine.x);
      visual.detection.material.color.setHex(scan > 0 ? MINT : RED);
      visual.detection.material.opacity = 0.13 + 0.72 * scan;
    }
    for (const supply of dive.supplyBeacons) {
      const visual = this.features.supplies.get(supply.id);
      if (!visual) continue;
      visual.root.visible = !supply.collected;
      visual.lamp.material.opacity = 0.76 + 0.17 * Math.sin(t * 4 + supply.x);
    }
    for (const buoy of dive.checkpointBuoys) {
      this.features.checkpoints.get(buoy.id)?.lamp.material.color.setHex(dive.checkpoint?.id === buoy.id ? MINT : GOLD);
    }
    for (const gate of dive.listeningGates) {
      const visual = this.features.gates.get(gate.id);
      if (!visual) continue;
      const progress = gate.unlocked ? 1 : Math.max(gate.syncProgress, gate.bypassProgress);
      const ink = gate.unlocked ? MINT : progress > 0 ? AMBER : RED;
      visual.ring.material.color.setHex(ink);
      visual.guides.forEach(guide => guide.material.color.setHex(ink));
      visual.segments.forEach((segment, index) => {
        segment.visible = progress > index / visual.segments.length;
        segment.material.color.setHex(ink);
      });
      visual.opening = lerp(visual.opening, gate.unlocked ? 1 : 0, damping);
      for (const { mesh, angle } of visual.blades) {
        const travel = gate.apertureRadius * 1.15 * visual.opening;
        mesh.visible = visual.opening < 0.98;
        mesh.position.y = Math.sin(angle) * travel;
        mesh.position.z = -Math.cos(angle) * travel;
      }
    }
    for (const cache of dive.resonanceCaches) {
      const visual = this.features.caches.get(cache.id);
      if (!visual) continue;
      visual.root.visible = !cache.unlocked;
      if (cache.unlocked) continue;
      visual.crystal.rotation.y = t * 1.4;
      visual.crystal.rotation.x = Math.sin(t * 1.1) * 0.3;
      visual.crystal.position.y = 2 + Math.sin(t * 2.4 + cache.x) * 1.6;
      visual.rings[0].rotation.z = t * 1.2;
      visual.rings[1].rotation.y = -t * 1.5;
    }
  }

  private updateCombat(dive: ConsoleFrame['dive'], t: number) {
    this.combat.torpedoes.forEach((visual, i) => {
      const torp = dive.torpedoes[i];
      visual.root.visible = Boolean(torp);
      if (!torp) return;
      visual.root.position.set(...toWorldPosition(torp));
      visual.root.rotation.y = -Math.atan2(torp.vy, torp.vx);
      visual.wake.scale.y = 0.9 + 0.35 * Math.sin(t * 36 + i);
    });

    this.combat.flares.forEach((visual, i) => {
      const flare = dive.flares[i];
      visual.root.visible = Boolean(flare);
      if (!flare) return;
      visual.root.position.set(...toWorldPosition(flare, -1.5 + Math.sin(t * 4 + i) * 0.8));
      const flicker = 0.78 + 0.22 * Math.sin(t * 29 + i * 3);
      visual.core.scale.setScalar(1.8 * flicker);
      visual.halo.scale.setScalar(5.5 + 1.8 * flicker);
      visual.light.intensity = 460 * flicker;
    });

    this.combat.explosions.forEach((visual, i) => {
      const exp = dive.explosions[i];
      visual.root.visible = Boolean(exp);
      if (!exp) return;
      const age = clamp((dive.elapsedMs - exp.createdMs) / EXPLOSION_MS, 0, 1);
      visual.root.position.set(...toWorldPosition(exp));
      const color = exp.kind === 'LEVIATHAN_HIT' ? CYAN : AMBER;
      visual.ring.material.color.setHex(color);
      visual.ring.scale.setScalar(4 + age * 46);
      visual.ring.material.opacity = (1 - age) * 0.85;
      visual.core.scale.setScalar(lerp(8, 22, age));
      visual.core.material.opacity = (1 - age) ** 1.6 * 0.92;
      visual.shards.forEach((shard, s) => {
        const [dx, dy, dz] = visual.dirs[s]!;
        const dist = age * 34;
        shard.position.set(dx * dist, dy * dist, dz * dist);
        shard.rotation.set(age * 6, age * 8, s);
        shard.material.opacity = (1 - age) * 0.85;
      });
    });
  }

  private updateDontLookEye(dive: ConsoleFrame['dive'], t: number, reducedMotion: boolean) {
    const dl = dive.dontLook;
    if (dl.phase !== 'WARN' && dl.phase !== 'PASS') {
      this.dontLookEye.root.visible = false;
      return;
    }
    this.dontLookEye.root.visible = true;
    const sweep = dl.phase === 'WARN' ? -1.15 + dl.progress * 0.45 : -0.7 + dl.progress * 1.45;
    const [wx, wy, wz] = toWorldPosition(dive.player);
    const jitter = reducedMotion ? 0 : Math.sin(t * 9) * 0.45;
    this.dontLookEye.root.position.set(wx + 24, wy + jitter, wz + sweep * 18);
    this.dontLookEye.root.lookAt(wx, wy, wz);
  }

  private updatePhantom(player: Point, progress: number | null) {
    this.phantom.root.visible = progress !== null;
    if (progress === null) return;
    this.phantom.root.position.set(player.x + 115, 2, player.y + lerp(-68, 68, progress));
    this.phantom.mat.opacity = Math.sin(progress * Math.PI) * 0.9;
  }

  private updateSnow(player: Point, t: number, levelId?: LevelId) {
    const { offsets, positions } = this.snow;
    for (let i = 0; i < positions.count; i += 1) {
      const j = i * 3;
      positions.setXYZ(i,
        wrap(offsets[j]! - t * (levelId === 2 ? 3.6 : 1.45), 360, player.x - 83),
        wrap(offsets[j + 1]! + t * (levelId === 3 ? 2.5 : 0.27), 120, -47),
        wrap(offsets[j + 2]! + (levelId === 2 ? 5 * Math.sin(t * 0.13 + offsets[j]!) : 0), 260, player.y - 130));
    }
    positions.needsUpdate = true;
  }

  getResourceStats(): { geometries: number; textures: number; programs: number; resolutionScale: number } {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      programs: this.renderer.info.programs?.length ?? 0,
      resolutionScale: this.resScaler.getScale(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const textures = [this.basaltTextures, this.hullTextures].flatMap(set => set ? [set.map, set.bumpMap] : []);
    disposeSceneGraph(this.scene, textures);
    for (const pass of this.composer?.passes ?? []) pass.dispose();
    this.composer?.dispose();
    this.renderer.renderLists?.dispose?.();
    this.renderer.dispose();
    scheduleContextRelease(this.renderer.domElement, () => this.renderer.forceContextLoss());
  }
}
