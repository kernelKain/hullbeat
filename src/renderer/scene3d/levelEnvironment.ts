import * as THREE from 'three';
import type { LevelId } from '../../engine/campaign';
import { canyonLength, roadFeatureY } from '../../engine/canyonNetwork';
import { centerY } from '../../engine/predatorAi';
import { campaignObstacles, type RockPillar } from '../../engine/stealthEngine';
import { createLavaMaterial, createVolumetricBeamMaterial } from './abyssalShaders';
import type { BiomePalette } from './AbyssalScene';
import { createBasaltTextureSet, type ProceduralTextureSet } from './proceduralTextures';

interface WorldTheme {
  palette: BiomePalette;
  density: number;
  ambient: number;
  key: readonly [color: number, intensity: number];
  rim: readonly [color: number, intensity: number];
  exposure: number;
}

const THEMES: Record<LevelId, WorldTheme> = {
  1: {
    palette: { fogHex: 0x17635e, ambientSkyHex: 0x99efcf, ambientGroundHex: 0x49765b, rockHex: 0x5f8267, rockEmissiveHex: 0x132b23, wireHex: 0x4fffb0 },
    density: 0.0035, ambient: 2.2, key: [0xffda8b, 2.2], rim: [0x55f3db, 0.82], exposure: 1.22,
  },
  2: {
    palette: { fogHex: 0x102c31, ambientSkyHex: 0x75afba, ambientGroundHex: 0x522c18, rockHex: 0x416368, rockEmissiveHex: 0x071f22, wireHex: 0xffb84d },
    density: 0.0053, ambient: 1.23, key: [0x8fd6ef, 1.12], rim: [0xf98a3a, 1.32], exposure: 1.13,
  },
  3: {
    palette: { fogHex: 0x21070b, ambientSkyHex: 0xff5a4b, ambientGroundHex: 0x31060d, rockHex: 0x252125, rockEmissiveHex: 0x0a0205, wireHex: 0xff5c5c },
    density: 0.0078, ambient: 0.68, key: [0xff7766, 0.64], rim: [0xff4311, 1.52], exposure: 1.16,
  },
};

const FLOOR = -24;
const TAU = Math.PI * 2;
type XYZ = [number, number, number];

function mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, at?: XYZ) {
  const node = new THREE.Mesh(geometry, material);
  if (at) node.position.set(...at);
  parent.add(node);
  return node;
}

function group(parent: THREE.Object3D, name: string, at: XYZ = [0, 0, 0]) {
  const root = new THREE.Group();
  root.name = name;
  root.position.set(...at);
  parent.add(root);
  return root;
}

function light(parent: THREE.Object3D, color: number, intensity: number, range: number, at: XYZ) {
  const source = new THREE.PointLight(color, intensity, range, 2);
  source.position.set(...at);
  parent.add(source);
  return source;
}

function makeArch(root: THREE.Group, obstacle: RockPillar, stone: THREE.MeshStandardMaterial) {
  root.name = 'Coral Arch';
  const { radius, halfHeight = 4, z = 0 } = obstacle;
  const span = radius * 1.28;
  const leg = FLOOR - z;
  const path = new THREE.CatmullRomCurve3([
    new THREE.Vector3(1, leg, -span), new THREE.Vector3(0, -3.5, -span * 0.9),
    new THREE.Vector3(-4, 0, 0), new THREE.Vector3(1, -2, span * 0.86), new THREE.Vector3(4, leg, span),
  ]);
  const bridge = mesh(root, new THREE.TubeGeometry(path, 18, halfHeight, 8), stone);
  bridge.scale.x = 2.3;
  const branches = new THREE.ConeGeometry(1, 1, 6);
  const coral = new THREE.MeshStandardMaterial({ color: 0xff8182, emissive: 0x622833, roughness: 0.68 });
  for (let i = 0; i < 12; i++) {
    const t = 0.16 + i * 0.064;
    const p = path.getPoint(t);
    const branch = mesh(root, branches, coral, [p.x * 2.3 + (i % 2 ? 3 : -3), p.y + 4, p.z]);
    branch.scale.set(1.5 + i % 3, 5 + (i % 4) * 2, 1.3);
    branch.rotation.z = 0.38 * Math.cos(i * 3);
  }
}

function makeWreckObstacle(root: THREE.Group, obstacle: RockPillar, steel: THREE.MeshStandardMaterial) {
  const gantry = obstacle.kind === 'CARGO_GANTRY';
  root.name = gantry ? 'Cargo Gantry' : 'Fallen Cargo';
  const r = obstacle.radius;
  const strut = new THREE.BoxGeometry(1, 1, 1);
  const guide = new THREE.MeshBasicMaterial({ color: gantry ? 0xffc36d : 0xff784b, toneMapped: false });
  for (const side of [-1, 1]) {
    const rail = mesh(root, strut, steel, [side * r * 0.62, 0, 0]);
    rail.scale.set(3.5, gantry ? 10 : 12, r * 2.3);
    const edge = mesh(root, strut, guide, [side * r * 0.64, gantry ? -5.1 : 6.05, 0]);
    edge.scale.set(0.7, 0.45, r * 2);
    const sideRail = mesh(root, strut, steel, [0, -0.4, side * r * 0.96]);
    sideRail.scale.set(r * 1.55, 5, 4);
    if (gantry) {
      const post = mesh(root, strut, steel, [0, -17, side * r * 1.08]);
      post.scale.set(4, 38, 5);
    }
  }
  for (let i = 0; i < 5; i++) {
    const bed = mesh(root, strut, steel, [0, (i % 2 ? 1 : -1) * 2, (i - 2) * r * 0.39]);
    bed.rotation.y = (i % 2 ? 1 : -1) * 0.34;
    bed.scale.set(r * 1.7, gantry ? 3.2 : 7, gantry ? 3 : 8);
  }
  light(root, 0xff9149, 460, 62, [-r * 0.65, -7.5, 0]);
}

function makeCalderaObstacle(root: THREE.Group, obstacle: RockPillar, stone: THREE.MeshStandardMaterial) {
  const vent = obstacle.kind === 'MAGMA_VENT';
  root.name = vent ? 'Magma Vent' : 'Obsidian Stalactite';
  const r = obstacle.radius;
  const basalt = new THREE.CylinderGeometry(vent ? 0.48 : 0.76, vent ? 0.94 : 0.04, 1, 6, 2);
  const body = mesh(root, basalt, stone, [0, vent ? -2.5 : 9, 0]);
  body.scale.set(r, vent ? 24 : 40, r * 0.8);
  body.rotation.y = 0.72;
  const magma = new THREE.MeshBasicMaterial({ color: vent ? 0xff5213 : 0xaa3020, toneMapped: false });
  if (vent) {
    const lip = mesh(root, new THREE.TorusGeometry(r * 0.46, 1.8, 5, 13), magma, [0, 9.1, 0]);
    lip.rotation.x = -Math.PI / 2;
    light(root, 0xff4713, 930, 93, [0, 12, 0]);
  }
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * TAU;
    const spire = mesh(root, basalt, stone, [r * 0.51 * Math.cos(a), vent ? -6.5 : 8 + 2 * i, r * 0.56 * Math.sin(a)]);
    spire.scale.set(r * 0.32, vent ? 17 - i : 24 + i * 2, r * 0.32);
    spire.rotation.z = 0.2 * Math.sin(a);
    if (!vent) {
      const chip = mesh(root, new THREE.BoxGeometry(0.4, 4, 1.2), magma, [r * 0.56 * Math.cos(a) - 2, 2 + i, r * 0.56 * Math.sin(a)]);
      chip.rotation.z = 0.28 * Math.cos(a);
    }
  }
}

function warmSun(root: THREE.Group) {
  const beams = new THREE.ConeGeometry(21, 86, 23, 1, true);
  const material = createVolumetricBeamMaterial(0xffdc83, 0.30);
  const sun = group(root, 'Warm Surface Sunbeams');
  for (const cluster of [88, 240, 620, 1260, 2330, 3060]) {
    for (let i = 0; i < 4; i++) {
      const x = cluster + i * 22;
      const beam = mesh(sun, beams, material, [x, 20, centerY(x) + (i % 2 ? 29 : -29)]);
      beam.rotation.z = -0.2 - i * 0.07;
      beam.scale.set(0.78 + i * 0.20, 1, 0.78 + i * 0.24);
    }
  }
  return material;
}

function wrecks(root: THREE.Group, steel: THREE.MeshStandardMaterial) {
  const shape = new THREE.Shape().moveTo(-35, -16).lineTo(-27, 9).lineTo(-5, 25)
    .lineTo(19, 19).lineTo(24, 25).lineTo(51, 16).lineTo(44, 10).lineTo(52, 5).lineTo(41, -11).lineTo(12, -18).closePath();
  const plates = new THREE.ExtrudeGeometry(shape, { depth: 1.6, bevelEnabled: false });
  const ribs = new THREE.TorusGeometry(1, 0.068, 7, 20, Math.PI * 1.16);
  const bolt = new THREE.SphereGeometry(1.15, 6, 4);
  const rivet = new THREE.MeshStandardMaterial({ color: 0x432824, metalness: 0.6, roughness: 0.64 });
  const amber = new THREE.MeshBasicMaterial({ color: 0xffab42, toneMapped: false, transparent: true });
  const lamps: THREE.PointLight[] = [];
  for (const [x, side] of [[225, -1], [620, 1], [1515, -1], [1670, 1], [2300, -1], [3800, -1]] as const) {
    const bow = group(root, 'Fractured Ship Bow', [x, -9, roadFeatureY(x, side * 62, 32, 2)]);
    bow.rotation.y = side * -0.22;
    for (const sign of [-1, 1]) {
      const plate = mesh(bow, plates, steel, [0, 6, sign * 17]);
      plate.rotation.x = sign * 0.24;
      for (let j = 0; j < 8; j++) {
        mesh(bow, bolt, rivet, [j * 8 - 23, 13, sign * 17.6]);
        mesh(bow, bolt, rivet, [j * 8 - 23, 21, sign * 20.4]);
      }
    }
    for (let j = 0; j < 7; j++) {
      const rib = mesh(bow, ribs, steel, [j * 13 - 30, 2, 0]);
      rib.rotation.set(0, Math.PI / 2, 0.1 * j);
      rib.scale.set(20 + j, 24, 13);
    }
    mesh(bow, bolt, amber, [-21, 23, -8]).scale.set(2.1, 2.9, 2.1);
    lamps.push(light(bow, 0xff9236, 820, 95, [-22, 24, -8]));
  }
  return { amber, lamps };
}

function lavaFlows(root: THREE.Group) {
  const material = createLavaMaterial();
  const ashPositions: number[] = [];
  const ashSources: { x: number; y: number }[] = [];
  for (const x of [190, 525, 1440, 2380, 2950, 3920, 4340, 4970, 5070]) {
    for (const side of [-1, 1]) {
      const river = new THREE.BufferGeometry();
      const pos: number[] = [], uv: number[] = [], indices: number[] = [];
      for (let i = 0; i <= 28; i++) {
        const u = i / 28;
        const px = x + 132 * u;
        const z = roadFeatureY(px, side * (30 + 18 * Math.sin(u * 4.6 + x)), 14, 3);
        const width = 3 + 5.9 * Math.sin(Math.PI * u) ** 2;
        for (const n of [-1, 1]) {
          pos.push(px, -20.8 + 0.62 * Math.sin(i * 0.7), z + width * n);
          uv.push(u, (n + 1) * 0.5);
        }
        const a = i * 2;
        if (i > 0) indices.push(a - 2, a, a - 1, a - 1, a, a + 1);
      }
      river.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      river.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      river.setIndex(indices);
      mesh(root, river, material).name = 'Lava River';
      ashSources.push({ x: x + 32, y: roadFeatureY(x + 32, side * 37, 7, 3) });
    }
  }
  const points = new THREE.BufferGeometry();
  for (const source of ashSources) for (let i = 0; i < 18; i++) ashPositions.push(source.x, FLOOR, source.y);
  const positions = new THREE.Float32BufferAttribute(ashPositions, 3).setUsage(THREE.DynamicDrawUsage);
  points.setAttribute('position', positions);
  const ash = new THREE.Points(points, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: `void main() {
      vec4 p = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * p;
      gl_PointSize = clamp(1400.0 / max(5.0, -p.z), 1.0, 82.0);
    }`,
    fragmentShader: `void main() {
      float a = 1.0 - smoothstep(0.02, 0.5, length(gl_PointCoord - 0.5));
      gl_FragColor = vec4(0.48, 0.12, 0.075, 0.23 * a * a);
    }`,
  }));
  ash.name = 'Hydrothermal Ash Plumes';
  ash.frustumCulled = false;
  root.add(ash);
  return { material, positions, sources: ashSources };
}

export function buildLevelEnvironment(scene: THREE.Scene, id: LevelId, textureSet?: ProceduralTextureSet) {
  const theme = THEMES[id];
  const root = group(scene, `${id === 1 ? 'Shelf' : id === 2 ? 'Graveyard' : 'Caldera'} Terrain`);
  const hemi = new THREE.HemisphereLight(theme.palette.ambientSkyHex, theme.palette.ambientGroundHex, theme.ambient);
  const key = new THREE.DirectionalLight(...theme.key);
  key.position.set(-19, 74, -34);
  const rim = new THREE.DirectionalLight(...theme.rim);
  rim.position.set(42, 18, 65);
  scene.add(hemi, key, rim);
  const texture = textureSet ?? createBasaltTextureSet(id);
  const rock = new THREE.MeshStandardMaterial({
    color: id === 1 ? 0xd5a893 : id === 2 ? 0x9e6752 : 0x453642,
    emissive: id === 1 ? 0x38261c : id === 2 ? 0x34200e : 0x210806,
    map: texture.map, bumpMap: texture.bumpMap, bumpScale: id === 3 ? 3.2 : 1.8,
    roughness: id === 2 ? 0.61 : 0.79, metalness: id === 2 ? 0.7 : 0.05, side: THREE.DoubleSide,
  });
  const landmarks = new Map<string, THREE.Group>();
  for (const obstacle of campaignObstacles(id)) {
    const marker = group(root, '', [obstacle.x, obstacle.z ?? 0, obstacle.y]);
    if (id === 1) makeArch(marker, obstacle, rock);
    else if (id === 2) makeWreckObstacle(marker, obstacle, rock);
    else makeCalderaObstacle(marker, obstacle, rock);
    landmarks.set(obstacle.id, marker);
  }
  const surface = id === 1 ? warmSun(root) : null;
  const wreck = id === 2 ? wrecks(root, rock) : null;
  const lava = id === 3 ? lavaFlows(root) : null;
  if (id === 3) {
    const x = canyonLength(id) - 64;
    light(root, 0xff552b, 1350, 144, [x, 3, centerY(x)]);
  }
  function update(t: number, reducedMotion: boolean) {
    if (surface) surface.uniforms.uTime.value = t;
    if (wreck) {
      wreck.amber.opacity = reducedMotion ? 0.88 : 0.71 + 0.29 * Math.cos(t * 3.1) ** 8;
      wreck.lamps.forEach((lamp, i) => { lamp.intensity = reducedMotion ? 730 : 420 + 720 * Math.cos(t * 2.1 + i * 0.61) ** 8; });
    }
    if (lava) {
      lava.material.uniforms.uTime!.value = t;
      lava.sources.forEach((source, j) => {
        for (let i = 0; i < 18; i++) {
          const age = (i / 18 + t * 0.075 + j * 0.13) % 1;
          const angle = i * 2.4 + j;
          const spread = 4 + age * 14;
          lava.positions.setXYZ(j * 18 + i, source.x + Math.cos(angle) * spread, FLOOR + age * 72, source.y + Math.sin(angle) * spread);
        }
      });
      lava.positions.needsUpdate = true;
    }
  }
  return { theme, hemi, key, landmarks, update };
}
