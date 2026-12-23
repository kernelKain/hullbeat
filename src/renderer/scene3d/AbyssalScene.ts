import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import {
  BloomPerformanceGovernor,
  createCausticFloorMaterial,
  createListeningGateMaterial,
  createVolumetricBeamMaterial,
  type ListeningGateMaterial,
} from './abyssalShaders';
import {
  createBasaltTextureSet,
  createHullMetalTextureSet,
  type ProceduralTextureSet,
} from './proceduralTextures';
import { MarineLifeSystem } from './marineLife';
import { CANYON_FORKS, canyonOuterHalfWidthAt, roadFeatureY, type CanyonFork } from '../../engine/canyonNetwork';
import { centerY, type Point, type Sector } from '../../engine/predatorAi';
import { createWorldFeatures, halfWidth, MOVE_PER_SECOND, sectorAt } from '../../engine/stealthEngine';
import type { ConsoleFrame } from '../fixtureDive';

export type CameraMode = 'chase' | 'cockpit';
export interface AbyssalSceneOptions { canvas: HTMLCanvasElement; width: number; height: number; dpr?: number }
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

export function toWorldPosition({ x, y }: Point, elevation = 0): XYZ { return [x, elevation, y]; }
export function sectorFogDensity(sector: Sector): number { return FOG[sector]; }
export function cameraPose({ x, y }: Point, mode: CameraMode): { position: XYZ; target: XYZ } {
  return mode === 'chase'
    ? { position: [x - 44, 17, y], target: [x + 95, -2, y] }
    : { position: [x + 10, 2.5, y], target: [x + 140, -1, y] };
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

function addSeamounts(scene: THREE.Scene, rock: THREE.MeshStandardMaterial, wire: THREE.LineBasicMaterial) {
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
  for (const fork of CANYON_FORKS) {
    const geometry = createSeamountGeometry(fork);
    const basalt = rock.clone();
    basalt.color.setHex(mixHex(BIOMES[fork.sector].rockHex, 0x75989b, 0.48));
    basalt.emissive.setHex(mixHex(BIOMES[fork.sector].rockEmissiveHex, 0x203637, 0.6));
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

function trench(scene: THREE.Scene, sphere: THREE.SphereGeometry, basalt: ProceduralTextureSet) {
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
  const columns = Array.from({ length: 261 }, (_, i) => Math.min(3120, -120 + i * 12.5));
  columns.push(999.99, 1000, 1999.99, 2000);
  for (const fork of CANYON_FORKS) columns.push(fork.startX, fork.endX);
  columns.sort((a, b) => a - b);
  const levels = [-24, -17, -8, 0, 10, 23, 34, 42];
  for (const side of [-1, 1]) {
    const wall = grid(columns.length, levels.length, (column, row) => {
      const x = columns[column]!;
      const y = levels[row]!;
      const width = canyonOuterHalfWidthAt(x);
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
    return [x, FLOOR + relief, centerY(x) + across * (canyonOuterHalfWidthAt(x) + 1)];
  });
  const floorMaterial = createCausticFloorMaterial();
  scene.add(new THREE.Mesh(sediment, floorMaterial));
  addSeamounts(scene, rock, wire);

  // Sector 1 volumetric twilight sunbeam god-rays descending from surface
  const godRayGeo = new THREE.ConeGeometry(28, 128, 20, 1, true);
  const godRayMat = createVolumetricBeamMaterial(0x52f2df, 0.16);
  for (let i = 0; i < 7; i += 1) {
    const x = 130 + i * 130;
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
    const x = 160 + i * 60;
    const side = i % 2 === 0 ? 1 : -1;
    const z = centerY(x) + side * (canyonOuterHalfWidthAt(x) - 18 - seed(i * 19) * 34);
    solid(scene, stalkGeo, stalkMat, [x, FLOOR + 3.5, z]);
    const bulb = glow(scene, sphere, i % 3 === 0 ? CYAN : MINT, 0.75, [x, FLOOR + 7.2, z]);
    bulb.scale.setScalar(1.3 + seed(i * 11) * 0.9);
  }

  // Sector 2 biome props: sunken riveted shipwreck bulkheads + amber lava floor cracks
  const wreckSteel = new THREE.MeshStandardMaterial({ color: 0x3b2c23, emissive: 0x150d08, metalness: 0.65, roughness: 0.65 });
  const plateGeo = new THREE.BoxGeometry(22, 10, 3.2);
  const ribGeo = new THREE.TorusGeometry(9, 0.65, 6, 12, Math.PI);
  for (let i = 0; i < 8; i += 1) {
    const x = 1090 + i * 112;
    const side = i % 2 === 0 ? 1 : -1;
    const z = centerY(x) + side * (canyonOuterHalfWidthAt(x) - 24);
    const hullPlate = solid(scene, plateGeo, wreckSteel, [x, FLOOR + 4.2, z]);
    hullPlate.rotation.set(side * 0.25, side * 0.32, 0.14 * (i % 2 ? 1 : -1));
    const rib = solid(scene, ribGeo, wreckSteel, [x + 8, FLOOR + 1.5, z - side * 4]);
    rib.rotation.y = Math.PI / 2 + side * 0.2;
    const crack = glow(scene, new THREE.BoxGeometry(16, 0.5, 2.2), AMBER, 0.62, [x - 14, FLOOR + 0.35, roadFeatureY(x - 14, -side * 22, 9)]);
    crack.rotation.y = 0.4 * side;
  }

  // Sector 3 biome props: volcanic crimson magma fissures
  const magmaFissures: GlowMesh[] = [];
  for (let i = 0; i < 12; i += 1) {
    const x = 2060 + i * 78;
    const side = i % 2 === 0 ? 1 : -1;
    const z = roadFeatureY(x, side * (16 + seed(i * 31) * 32), 13);
    const fissure = glow(scene, new THREE.BoxGeometry(20 + seed(i * 7) * 14, 0.65, 2.6), i % 3 === 0 ? AMBER : RED, 0.72, [x, FLOOR + 0.4, z]);
    fissure.rotation.y = (seed(i * 13) - 0.5) * 1.1;
    magmaFissures.push(fissure);
  }

  for (const x of [1000, 2000]) {
    const center = centerY(x);
    const w = halfWidth(sectorAt(x));
    const arch = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x - 7, FLOOR, center - w),
      new THREE.Vector3(x - 2, 24, center - w + 3),
      new THREE.Vector3(x + 2, 43, center - w * 0.63),
      new THREE.Vector3(x + 9, 55, center + w * 0.08),
      new THREE.Vector3(x - 5, 36, center + w * 0.78),
      new THREE.Vector3(x - 7, FLOOR, center + w),
    ]);
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(arch, 26, 8, 5, false), rock));
    const color = x === 1000 ? AMBER : RED;
    const beacon = glow(scene, new THREE.BoxGeometry(7, 3, 15), color, 0.93, [x - 13, 33, center]);
    beacon.rotation.z = -0.14;
    pointLight(scene, color, 460, 95, [x - 14, 27, center]);
  }
  return { wire, rock, floorMaterial, godRayMat, magmaFissures };
}

function extraction(scene: THREE.Scene) {
  const gate = new THREE.Group();
  gate.position.set(3000, 5, centerY(3000));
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
  pointLight(gate, CYAN, 900, 160, [32, 0, 0]);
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
  const beams: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  for (const z of [-4.1, 4.1]) {
    solid(hull, sphere, steel, [-2.6, -0.55, z], [6.5, 1.35, 1.45]);
    glow(hull, sphere, CYAN, 1, [3.25, -0.55, z]).scale.setScalar(0.72);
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
  pointLight(hull, 0x6efbe8, 55, 42, [8.5, 1.5, 0]);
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
  return { root, hull, strobe, rotor, exhaust, propBubbles, aura, headlights, beams, beamMat };
}

function leviathan(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry) {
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
  return { root, jaw, tail, fin, lure, light, detection, weakSpotHalo, skin, eyes };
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
interface VentVisual { root: THREE.Group; cap: GlowMesh; light: THREE.PointLight; bubbles: GlowMesh[] }
interface PlumeVisual { root: THREE.Group; vapour: GlowMesh[]; floorRing: GlowMesh }
interface SalvageVisual { root: THREE.Group; crate: THREE.Group; light: THREE.PointLight; beacon: GlowMesh }
interface CurrentVisual { root: THREE.Group; streaks: GlowMesh[]; radius: number; pushY: number }
interface GateVisual { root: THREE.Group; curtain: THREE.Mesh<THREE.BufferGeometry, ListeningGateMaterial>; mat: ListeningGateMaterial; lamps: GlowMesh[]; light: THREE.PointLight }
interface CacheVisual { root: THREE.Group; crystal: THREE.Mesh; rings: [GlowMesh, GlowMesh]; light: THREE.PointLight }
interface TorpedoVisual { root: THREE.Group; wake: GlowMesh }
interface FlareVisual { root: THREE.Group; core: GlowMesh; halo: GlowMesh; light: THREE.PointLight }
interface ExplosionVisual { root: THREE.Group; ring: GlowMesh; core: GlowMesh; shards: GlowMesh[]; dirs: XYZ[] }

function worldObjects(scene: THREE.Scene, sphere: THREE.SphereGeometry, ring: THREE.BufferGeometry, basalt: ProceduralTextureSet, hullTex: ProceduralTextureSet) {
  const layout = createWorldFeatures();
  const mines = new Map<string, MineVisual>();
  const vents = new Map<string, VentVisual>();
  const plumes = new Map<string, PlumeVisual>();
  const salvagePods = new Map<string, SalvageVisual>();
  const steel = new THREE.MeshStandardMaterial({ color: 0x293b36, roughness: 0.55, metalness: 0.62, emissive: 0x131817 });
  const rock = new THREE.MeshStandardMaterial({ color: 0x2b302a, roughness: 0.91, emissive: 0x21140b });
  const salvageGold = new THREE.MeshStandardMaterial({ color: 0xd4a442, roughness: 0.32, metalness: 0.78, emissive: 0x4a3108 });
  const spikes = new THREE.ConeGeometry(0.75, 4.3, 5);
  const cable = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, FLOOR, 0, 0, -3, 0], 3));
  const cableInk = new THREE.LineBasicMaterial({ color: 0x9d736b, transparent: true, opacity: 0.58 });
  const stack = new THREE.CylinderGeometry(3.6, 5.2, 6, 8);
  const collar = new THREE.TorusGeometry(3.45, 0.42, 6, 16);
  const crateGeo = new THREE.BoxGeometry(5.2, 4.2, 5.2);
  const spikePlacement = new THREE.Object3D();
  const direction = new THREE.Vector3();
  const rootFor = (point: Point) => {
    const root = new THREE.Group();
    root.position.set(...toWorldPosition(point));
    scene.add(root);
    return root;
  };
  for (const mine of layout.mines) {
    const root = rootFor(mine);
    solid(root, sphere, steel, [0, 0, 0], [4, 3.8, 4]);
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
  for (const vent of layout.oxygenVents) {
    const root = rootFor(vent);
    solid(root, stack, steel, [0, FLOOR + 3, 0]);
    const cap = flatRing(root, collar, CYAN, 0.9, [0, FLOOR + 6, 0]);
    const light = pointLight(root, CYAN, 106, 58, [0, FLOOR + 8, 0]);
    const bubbles = Array.from({ length: 4 }, () => flatRing(root, ring, CYAN, 0.6));
    vents.set(vent.id, { root, cap, light, bubbles });
  }
  for (const plume of layout.thermalPlumes) {
    const root = rootFor(plume);
    solid(root, stack, rock, [0, FLOOR + 2, 0], [2.1, 0.85, 1.5]);
    const rim = flatRing(root, collar, 0xff9e44, 0.9, [0, FLOOR + 4.5, 0]);
    rim.scale.set(1.7, 1.15, 1);
    const floorRing = flatRing(root, ring, 0x409f91, 0.15, [0, FLOOR + 2.8, 0]);
    floorRing.scale.setScalar(plume.radius);
    const vapour = [0xff9e44, 0x2f8f82, 0x59c7b2].map((color) => flatRing(root, ring, color, 0.18));
    plumes.set(plume.id, { root, vapour, floorRing });
  }
  for (const pod of layout.salvagePods) {
    const root = rootFor(pod);
    root.add(new THREE.Line(cable, cableInk));
    const crate = new THREE.Group();
    root.add(crate);
    solid(crate, crateGeo, salvageGold);
    const beacon = glow(crate, sphere, GOLD, 0.9, [0, 3.2, 0]);
    beacon.scale.setScalar(1.05);
    flatRing(root, ring, GOLD, 0.35, [0, -2, 0]).scale.setScalar(11);
    const light = pointLight(root, GOLD, 160, 72, [0, 4, 0]);
    salvagePods.set(pod.id, { root, crate, light, beacon });
  }
  // Phase L: 10 sculpted 3D interior Rock Pillars, Arches & Sunken Wrecks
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
  for (const pillar of layout.rockPillars) {
    const root = rootFor(pillar);
    if (pillar.kind === 'SPIRE') {
      const h = 76;
      const body = solid(root, new THREE.CylinderGeometry(pillar.radius * 0.52, pillar.radius * 1.04, h, 9, 3), pillarRockMat, [0, FLOOR + h * 0.5 - 2, 0]);
      body.rotation.y = seed(pillar.x) * TAU;
      const cap = solid(root, new THREE.DodecahedronGeometry(pillar.radius * 0.62, 0), pillarRockMat, [0, FLOOR + h - 4, 0]);
      cap.scale.set(1, 1.35, 1);
      // Bioluminescent mineral vein rings on spire
      const vein = glow(root, new THREE.TorusGeometry(pillar.radius * 0.74, 0.42, 6, 18), pillar.x > 2000 ? RED : CYAN, 0.72, [0, -2, 0]);
      vein.rotation.x = Math.PI / 2;
    } else if (pillar.kind === 'ARCH') {
      const span = pillar.radius * 2.4;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, FLOOR - 2, -span),
        new THREE.Vector3(2, 16, -span * 0.65),
        new THREE.Vector3(-2, 30, 0),
        new THREE.Vector3(2, 16, span * 0.65),
        new THREE.Vector3(0, FLOOR - 2, span),
      ]);
      solid(root, new THREE.TubeGeometry(curve, 18, 6.2, 7, false), pillarRockMat);
      glow(root, sphere, CYAN, 0.75, [0, 25, 0]).scale.setScalar(1.8);
    } else {
      // WRECK_HULL: tilted sunken steel freighter bow & ribs
      const hullBox = solid(root, new THREE.BoxGeometry(pillar.radius * 1.75, 28, pillar.radius * 1.25), wreckHullMat, [0, FLOOR + 13, 0]);
      hullBox.rotation.set(0.18, seed(pillar.x) * 0.9 - 0.45, -0.22);
      const mast = solid(root, new THREE.CylinderGeometry(0.9, 1.5, 42, 6), wreckHullMat, [4, FLOOR + 24, 0]);
      mast.rotation.z = -0.35;
      glow(root, sphere, AMBER, 0.92, [10, FLOOR + 41, 0]).scale.setScalar(1.1);
    }
  }

  // Phase L: 3 Hydrothermal Cross-Current animated luminous streams
  const currents: CurrentVisual[] = [];
  const streakGeo = new THREE.BoxGeometry(1.4, 0.5, 16);
  for (const cur of layout.currents) {
    const root = rootFor(cur);
    const streaks = Array.from({ length: 10 }, () => glow(root, streakGeo, 0x5ceeff, 0.52));
    currents.push({ root, streaks, radius: cur.radius, pushY: cur.pushY });
  }

  // Phase K: 3 Towering 3D Abyssal Listening Gates (x = 760, 1740, 2680)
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
  for (const gx of [760, 1740, 2680]) {
    const hw = halfWidth(sectorAt(gx));
    const root = new THREE.Group();
    root.position.set(gx, 0, centerY(gx));
    scene.add(root);
    const lamps: GlowMesh[] = [];
    for (const side of [-1, 1]) {
      const z = side * (hw - 8);
      solid(root, new THREE.CylinderGeometry(4.2, 6.4, 68, 8), pylonMat, [0, 8, z]);
      const lamp = glow(root, sphere, RED, 0.95, [-3.8, 10, z - side * 3.5]);
      lamp.scale.setScalar(2.4);
      lamps.push(lamp);
    }
    const mat = createListeningGateMaterial();
    const curtain = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 - 12, 56), mat);
    curtain.rotation.y = Math.PI / 2;
    curtain.position.y = 4;
    root.add(curtain);
    const light = pointLight(root, RED, 520, 130, [-14, 6, 0]);
    gates.set(`gate-${gx}`, { root, curtain, mat, lamps, light });
  }

  // Phase K: 3 Crystalline Voice Resonance Caches (x = 580, 1490, 2320)
  const caches = new Map<string, CacheVisual>();
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0xc97cff,
    emissive: 0xa04dff,
    emissiveIntensity: 0.95,
    metalness: 0.25,
    roughness: 0.12,
  });
  for (const [cx, offset] of [[580, -36], [1490, 42], [2320, -28]] as const) {
    const root = rootFor({ x: cx, y: centerY(cx) + offset });
    const crystal = solid(root, new THREE.OctahedronGeometry(4.8, 0), crystalMat, [0, 2, 0]);
    const r1 = glow(root, new THREE.TorusGeometry(8.2, 0.32, 6, 28), 0xe2a8ff, 0.78, [0, 2, 0]);
    const r2 = glow(root, new THREE.TorusGeometry(11.4, 0.24, 6, 28), AMBER, 0.65, [0, 2, 0]);
    r2.rotation.x = Math.PI / 2;
    const light = pointLight(root, 0xc97cff, 260, 88, [0, 4, 0]);
    caches.set(`cache-${cx}`, { root, crystal, rings: [r1, r2], light });
  }

  return { mines, vents, plumes, salvagePods, currents, gates, caches };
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

function particles(scene: THREE.Scene) {
  const count = 650;
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  const offsets = new Float32Array(count * 3);
  const colors: number[] = [];
  for (let i = 0; i < count; i += 1) {
    offsets.set([seed(i * 3) * 360, seed(i * 3 + 1) * 120, seed(i * 3 + 2) * 260], i * 3);
    const bright = seed(i + 182) * 0.66 + 0.34;
    colors.push(0.2 * bright, 0.93 * bright, (i % 4 ? 0.78 : 1) * bright);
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
    map: texture, size: 0.92, transparent: true, opacity: 0.8, depthWrite: false, vertexColors: true,
    blending: THREE.AdditiveBlending,
  }));
  snow.frustumCulled = false;
  scene.add(snow);
  return { positions, offsets, texture };
}

function wrap(value: number, span: number, origin: number) {
  return ((value - origin) % span + span) % span + origin;
}

export class AbyssalScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly bloomGov = new BloomPerformanceGovernor();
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
  private readonly trenchParts: ReturnType<typeof trench>;
  private readonly marineLife: MarineLifeSystem;
  private readonly airlock: ReturnType<typeof extraction>;
  private readonly sub: ReturnType<typeof submarine>;
  private readonly predator: ReturnType<typeof leviathan>;
  private readonly phantom: ReturnType<typeof createPhantomSilhouette>;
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

  constructor({ canvas, width, height, dpr = globalThis.devicePixelRatio || 1 }: AbyssalSceneOptions) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', alpha: false });
    this.pixelRatio = dpr;
    try {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.15;
      this.scene.background = this.bgColor;
      this.scene.fog = this.fog;
      this.hemi = new THREE.HemisphereLight(BIOMES[1].ambientSkyHex, BIOMES[1].ambientGroundHex, 1.65);
      this.scene.add(this.hemi);
      const fill = new THREE.DirectionalLight(0x74e8d8, 0.95);
      fill.position.set(-24, 68, 26);
      this.scene.add(fill);
      const rim = new THREE.DirectionalLight(0x286884, 0.42);
      rim.position.set(40, 28, -45);
      this.scene.add(rim);
      const sphere = new THREE.SphereGeometry(1, 24, 14);
      const ring = new THREE.TorusGeometry(1, 0.014, 6, 48);
      this.basaltTextures = createBasaltTextureSet();
      this.hullTextures = createHullMetalTextureSet();
      this.trenchParts = trench(this.scene, sphere, this.basaltTextures);
      this.marineLife = new MarineLifeSystem(this.scene);
      this.airlock = extraction(this.scene);
      this.sub = submarine(this.scene, sphere, ring, this.hullTextures);
      this.predator = leviathan(this.scene, sphere, ring);
      this.phantom = createPhantomSilhouette(this.scene);
      this.features = worldObjects(this.scene, sphere, ring, this.basaltTextures, this.hullTextures);
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(Math.max(1, width), Math.max(1, height)), 0.34, 0.32, 0.88);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.combat = createCombatPools(this.scene, sphere, ring);
      this.snow = particles(this.scene);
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
    this.pixelRatio = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 1.25) : 1;
    if (this.renderer.getPixelRatio() !== this.pixelRatio) this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.composer?.setPixelRatio(this.pixelRatio);
    this.composer?.setSize(width, height);
    this.bloomPass?.resolution.set(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setCameraMode(mode: CameraMode): void {
    this.mode = mode;
    this.sub.hull.visible = mode === 'chase';
  }

  render({ dive, timeMs }: ConsoleFrame, reducedMotion: boolean, scare?: ScareVisualState): void {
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

    // 3-Sector biome transition
    const biome = sectorBiomePalette(dive.player.x);
    this.bgColor.setHex(biome.fogHex);
    this.fog.color.setHex(biome.fogHex);
    this.fog.density = lerp(this.fog.density, sectorFogDensity(dive.sector), damping);
    this.hemi.color.setHex(biome.ambientSkyHex);
    this.hemi.groundColor.setHex(biome.ambientGroundHex);
    this.trenchParts.rock.color.setHex(biome.rockHex);
    this.trenchParts.rock.emissive.setHex(biome.rockEmissiveHex);
    this.trenchParts.wire.color.setHex(biome.wireHex);
    this.trenchParts.wire.opacity = scan > 0.01 ? lerp(0, 0.16, scan) : 0;
    this.trenchParts.floorMaterial.uniforms.uTime.value = t;
    this.trenchParts.floorMaterial.uniforms.uSectorMix.value = clamp(dive.player.x / 1000, 0, 2);
    this.trenchParts.floorMaterial.uniforms.uFogColor.value.setHex(biome.fogHex);
    this.trenchParts.floorMaterial.uniforms.uFogDensity.value = this.fog.density;
    this.trenchParts.floorMaterial.uniforms.uSubPos.value.set(dive.player.x, 0, dive.player.y);
    this.trenchParts.floorMaterial.uniforms.uScanStrength.value = scan;
    this.trenchParts.godRayMat.uniforms.uTime.value = t;
    for (let i = 0; i < this.trenchParts.magmaFissures.length; i += 1) {
      this.trenchParts.magmaFissures[i]!.material.opacity = 0.5 + 0.3 * Math.sin(t * 2.8 + i);
    }

    this.airlock.halo.rotation.x = t * 0.52;
    this.airlock.innerIris.rotation.x = -t * 0.78;
    const brownout = scare?.brownoutFactor ?? 1;
    const pingFired = progress !== null && (this.pingEnd !== dive.pingUntilMs || restart);
    this.marineLife.update(timeMs / 1000, dive.player, dive.boosting, pingFired, reducedMotion, brownout > 0.4);
    this.updateSubmarine(dive, t, damping, dt, reducedMotion, brownout);
    this.updatePredator(dive, t, damping, scan, snap);
    this.updateFeatures(dive, t, scan);
    this.updateCombat(dive, t);
    this.updatePhantom(dive.player, scare?.silhouetteProgress ?? null);
    this.updateSnow(dive.player, t);

    const deepEchoActive = dive.deepEchoUntilMs > dive.elapsedMs;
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

    const pose = cameraPose(dive.player, this.mode);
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
    if (dt > 0) this.bloomGov.recordFrameMs(dt * 1000);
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
    const { root, hull, rotor, aura, exhaust, propBubbles, strobe, headlights, beamMat } = this.sub;
    const breathElevation = reduced ? 0 : dive.depthTrim * 3.8;
    root.position.set(...toWorldPosition(dive.player, breathElevation));
    hull.rotation.x = lerp(hull.rotation.x, reduced ? 0 : -dive.bankRad, damping);
    hull.rotation.y = lerp(hull.rotation.y, reduced ? 0 : -dive.headingRad * 0.45, damping);
    hull.rotation.z = lerp(hull.rotation.z, reduced ? 0 : dive.depthTrim * 0.14 + clamp(dive.velocity.x / MOVE_PER_SECOND, -1, 1) * 0.06, damping);
    const speed = Math.hypot(dive.velocity.x, dive.velocity.y);
    rotor.rotation.x = reduced ? 0 : (rotor.rotation.x + dt * (3 + speed * 0.25 + (dive.boosting ? 18 : 0))) % TAU;
    strobe.material.opacity = 0.44 + 0.48 * (0.5 + Math.sin(t * 4.7) * 0.5);
    exhaust.material.color.setHex(dive.boosting ? AMBER : CYAN);
    exhaust.material.opacity = dive.boosting ? 0.51 + 0.1 * Math.sin(t * 23) : 0.1 + speed / 720;
    exhaust.scale.y = dive.boosting ? 1.55 : 0.7;

    const headlightFactor = brownoutFactor * (dive.deadSilentActive ? 0.72 : 1);
    const scaledIntensity = headlightIntensity(BASE_HEADLIGHT_INTENSITY, headlightFactor);
    for (const light of headlights) light.intensity = scaledIntensity;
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
    aura.material.color.setHex(dive.inThermalPlume ? CYAN : dive.cabinNoise || dive.ringR >= 135 ? RED : dive.boosting || dive.ringR >= 65 ? AMBER : MINT);
    aura.material.opacity = dive.inThermalPlume ? 0.56 + 0.16 * Math.sin(t * 6) : 0.39;
  }

  private updatePredator(dive: ConsoleFrame['dive'], t: number, damping: number, scan: number, snap: boolean) {
    const p = dive.predator;
    const { root, jaw, tail, fin, light, lure, detection, skin, eyes , weakSpotHalo } = this.predator;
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

  private updateFeatures(dive: ConsoleFrame['dive'], t: number, scan: number) {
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
    for (const vent of dive.oxygenVents) {
      const visual = this.features.vents.get(vent.id);
      if (!visual) continue;
      visual.root.position.set(...toWorldPosition(vent));
      visual.cap.material.opacity = vent.collected ? 0.21 : 0.92;
      visual.light.intensity = vent.collected ? 0 : 106;
      visual.bubbles.forEach((bubble, i) => {
        bubble.visible = !vent.collected;
        if (vent.collected) return;
        const phase = (t * 0.36 + i / 4) % 1;
        bubble.position.set(1.6 * Math.sin(t * 2 + i), FLOOR + 6 + phase * 29, Math.cos(t * 1.6 + i) * 1.45);
        bubble.scale.setScalar(1.2 + 4.4 * phase);
        bubble.material.opacity = 0.82 * (1 - phase);
      });
    }
    for (const plume of dive.thermalPlumes) {
      const visual = this.features.plumes.get(plume.id);
      if (!visual) continue;
      visual.root.position.set(...toWorldPosition(plume));
      visual.floorRing.material.opacity = 0.16 + scan * 0.3;
      visual.vapour.forEach((ring, i) => {
        const phase = (t * 0.27 + i / 3) % 1;
        ring.position.set(Math.cos(t * 1.1 + i) * 9 * phase, FLOOR + 5 + phase * 63, Math.sin(t + i) * 7 * phase);
        ring.scale.setScalar(4 + phase * (plume.radius * 0.67));
        ring.rotation.set(-Math.PI / 2 + 0.23 * Math.sin(t + i), 0.2 * Math.cos(t + i), 0);
        ring.material.opacity = 0.52 * (1 - phase);
      });
    }
    for (const pod of dive.salvagePods) {
      const visual = this.features.salvagePods.get(pod.id);
      if (!visual) continue;
      visual.root.visible = !pod.collected;
      if (pod.collected) continue;
      visual.root.position.set(...toWorldPosition(pod, Math.sin(t * 2.1 + pod.x) * 1.6));
      visual.crate.rotation.y = t * 1.15;
      visual.beacon.material.opacity = 0.62 + 0.36 * Math.sin(t * 5.2);
      visual.light.intensity = 135 + 45 * Math.sin(t * 5.2);
    }
    for (const cur of this.features.currents) {
      const dir = Math.sign(cur.pushY) || 1;
      cur.streaks.forEach((streak, i) => {
        const phase = (t * 0.9 + i / cur.streaks.length) % 1;
        const xOff = (seed(i * 19 + cur.radius) - 0.5) * cur.radius * 1.1;
        const yOff = -10 + seed(i * 31 + 7) * 24;
        const zOff = (phase - 0.5) * cur.radius * 1.65 * dir;
        streak.position.set(xOff, yOff, zOff);
        streak.material.opacity = Math.sin(phase * Math.PI) * 0.56;
      });
    }
    for (const gate of dive.listeningGates) {
      const visual = this.features.gates.get(gate.id);
      if (!visual) continue;
      visual.mat.uniforms.uTime.value = t;
      visual.mat.uniforms.uSync.value = gate.syncProgress;
      visual.mat.uniforms.uUnlocked.value = gate.unlocked ? 1 : 0;
      visual.curtain.position.y = gate.unlocked ? 38 : 4;
      const col = gate.unlocked ? MINT : gate.syncProgress > 0.3 ? AMBER : RED;
      for (const lamp of visual.lamps) lamp.material.color.setHex(col);
      visual.light.color.setHex(col);
      visual.light.intensity = gate.unlocked ? 180 : 540 + 120 * Math.sin(t * 5);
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
      visual.light.intensity = 240 + 70 * Math.sin(t * 4.2);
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

  private updatePhantom(player: Point, progress: number | null) {
    this.phantom.root.visible = progress !== null;
    if (progress === null) return;
    this.phantom.root.position.set(player.x + 115, 2, player.y + lerp(-68, 68, progress));
    this.phantom.mat.opacity = Math.sin(progress * Math.PI) * 0.9;
  }

  private updateSnow(player: Point, t: number) {
    const { offsets, positions } = this.snow;
    for (let i = 0; i < positions.count; i += 1) {
      const j = i * 3;
      positions.setXYZ(i,
        wrap(offsets[j]! - t * 1.45, 360, player.x - 83),
        wrap(offsets[j + 1]! + t * 0.27, 120, -47),
        wrap(offsets[j + 2]!, 260, player.y - 130));
    }
    positions.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.marineLife?.dispose();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.scene.traverse((object) => {
      if (object instanceof THREE.InstancedMesh) object.dispose();
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return;
      geometries.add(object.geometry);
      if (Array.isArray(object.material)) for (const material of object.material) materials.add(material);
      else materials.add(object.material);
    });
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
    this.snow?.texture.dispose();
    this.basaltTextures?.dispose();
    this.hullTextures?.dispose();
    this.composer?.dispose();
    this.scene.clear();
    this.renderer.dispose();
  }
}
