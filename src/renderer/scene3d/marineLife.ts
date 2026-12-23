import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LevelId } from '../../engine/campaign';
import { canyonBoundsAt, canyonForks, canyonLength } from '../../engine/canyonNetwork';
import { centerY, type Point } from '../../engine/predatorAi';
import { disposeSceneGraph } from './sceneResources';

const TAU = Math.PI * 2;
const FLOOR = -24;
const FISH_COUNT = 45;
const ARM_COUNT = 8;
const ARM_SEGMENTS = 6;
const { clamp } = THREE.MathUtils;
const UP = new THREE.Vector3(0, 1, 0);
const VISIBLE_RANGE = 490;
const INK_DURATION = 4.4;

function seeded(i: number): number {
  const n = Math.sin(i * 32.813 + 77.23) * 53916.21;
  return n - Math.floor(n);
}

function mesh(parent: THREE.Group, geometry: THREE.BufferGeometry, material: THREE.Material) {
  const node = new THREE.Mesh(geometry, material);
  parent.add(node);
  return node;
}

function glimmer(color: number) {
  return new THREE.MeshBasicMaterial({ color, toneMapped: false });
}

function fishGeometry(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(1, 9, 6).scale(1.85, 0.66, 0.43);
  const tail = new THREE.ConeGeometry(0.88, 1.4, 4).rotateZ(-Math.PI / 2).scale(1, 1, 0.31).translate(-1.75, 0, 0);
  const fish = mergeGeometries([body, tail]);
  body.dispose();
  tail.dispose();
  return fish;
}

function createSchools(root: THREE.Group, levelId?: LevelId) {
  if (levelId === 3) return [];
  const geometry = fishGeometry();
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const [shelf, narrows] = canyonForks(levelId);
  const shelfX = levelId ? (shelf!.startX + shelf!.endX) / 2 : 530;
  const narrowsX = levelId ? narrows!.startX + 80 : 1340;
  const schools = [
    { x: 260, y: 20, color: 0x80f9c8, road: null },
    { x: shelfX, y: shelf!.northCenterY(shelfX), color: 0x75ecff, road: shelf!.northCenterY },
    { x: narrowsX, y: narrows!.southCenterY(narrowsX), color: 0xdbf6a6, road: narrows!.southCenterY },
  ];
  if (levelId === 1) {
    for (const [index, x] of [107, 168, 315, 810, 1180, 2240, 3040].entries()) {
      schools.push({ x, y: centerY(x) + (index % 2 ? 21 : -34), color: index % 2 ? 0xf5d679 : 0x85ffd0, road: null });
    }
  }
  const count = levelId === 1 ? 61 : levelId === 2 ? 21 : FISH_COUNT;
  return schools.map(({ x, y, color, road }) => {
    const fish = new THREE.InstancedMesh(geometry, material, count);
    fish.name = 'Darting Fish School';
    fish.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    fish.frustumCulled = false;
    root.add(fish);
    const colors = new THREE.Color();
    const members = Array.from({ length: count }, (_, i) => {
      fish.setColorAt(i, colors.setHex(color).multiplyScalar(0.46 + seeded(i + x) * 0.54));
      return {
        phase: seeded(i * 7) * TAU,
        radius: 8 + 25 * seeded(i * 11),
        depth: 6 + 24 * seeded(i * 13),
        size: 0.68 + 0.88 * seeded(i * 19),
        elevation: seeded(i * 23) * 23 - 6,
      };
    });
    return { x, y, road, fish, members, scatter: 0, awayX: 0, awayY: 0 };
  });
}

function createOctopuses(root: THREE.Group, sphere: THREE.SphereGeometry, levelId?: LevelId) {
  if (levelId === 1 || levelId === 3) return [];
  const armsGeometry = new THREE.CylinderGeometry(0.77, 1.06, 1, 7);
  const skin = new THREE.MeshStandardMaterial({
    color: 0x965367, emissive: 0x36152f, emissiveIntensity: 0.84, roughness: 0.42, metalness: 0.15,
  });
  const eyes = glimmer(0xe691ff);
  const locations = canyonForks(levelId).map((fork) => {
    const x = fork.startX + (fork.endX - fork.startX) * 0.35;
    const y = fork.islandCenterY(x) + fork.islandHalfWidthAt(x) + 4;
    const elevation = 7 + fork.envelope(x) * 7;
    return { x, y, elevation };
  });
  if (levelId === 2) locations.push({ x: 1535, y: centerY(1535) - 28, elevation: 5 });
  return locations.map(({ x, y, elevation }) => {
    const head = new THREE.Group();
    head.name = levelId === 2 ? 'Giant Wreck Octopus' : 'Octopus';
    if (levelId === 2) head.scale.setScalar(1.9);
    root.add(head);
    const mantle = mesh(head, sphere, skin);
    mantle.scale.set(6, 6.8, 5.9);
    mantle.position.set(1.3, 3.2, 0);
    for (const side of [-1, 1]) {
      const eye = mesh(head, sphere, eyes);
      eye.position.set(-3.72, 3.5, 3.61 * side);
      eye.scale.set(1.15, 0.91, 0.85);
    }
    const arms = new THREE.InstancedMesh(armsGeometry, skin, ARM_COUNT * ARM_SEGMENTS);
    arms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    arms.frustumCulled = false;
    head.add(arms);

    const cloud = new THREE.Group();
    root.add(cloud);
    cloud.visible = false;
    const ink = new THREE.MeshBasicMaterial({
      color: 0x210c31, transparent: true, opacity: 0, depthWrite: false,
    });
    for (let i = 0; i < 6; i += 1) {
      const puff = mesh(cloud, sphere, ink);
      puff.position.set(-0.52 + seeded(i + 42) * 0.93, seeded(i * 13 + 22) * 0.63, seeded(i * 21 + 15) - 0.5);
      puff.scale.setScalar(0.42 + seeded(i + 9) * 0.46);
    }
    return { x, y, elevation, head, arms, cloud, ink, inkAt: -Infinity, lit: false };
  });
}

function createJellyfish(root: THREE.Group, levelId?: LevelId) {
  if (levelId === 3) return [];
  const bell = new THREE.SphereGeometry(1, 13, 8, 0, TAU, 0, Math.PI * 0.54);
  const colors = [0x69dfec, 0xc088e8].map((color) => new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.64, side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
  }));
  const strands = new THREE.BufferGeometry();
  const segments: number[] = [];
  for (let strand = 0; strand < 7; strand += 1) {
    const angle = strand / 7 * TAU;
    for (let step = 0; step < 5; step += 1) {
      for (const u of [step / 5, (step + 1) / 5]) {
        const radius = 0.56 + 0.11 * Math.sin(u * 9 + angle);
        segments.push(Math.cos(angle) * radius + u * u * 0.31, -u * (2.3 + seeded(strand) * 1.35), Math.sin(angle) * radius);
      }
    }
  }
  strands.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
  const trails = new THREE.LineBasicMaterial({ color: 0x8bd4f7, transparent: true, opacity: 0.63, depthWrite: false });
  return Array.from({ length: 18 }, (_, i) => {
    const group = new THREE.Group();
    root.add(group);
    const cap = mesh(group, bell, colors[i % 2]!);
    cap.scale.y = 0.77;
    const tentacles = new THREE.LineSegments(strands, trails);
    group.add(tentacles);
    const x = (i === 6 ? 1315 : 208 + i * 131) * canyonLength(levelId) / 3000;
    const fork = canyonForks(levelId).find((branch) => x > branch.startX && x < branch.endX);
    const y = fork ? (i % 2 ? fork.northCenterY(x) : fork.southCenterY(x))
      : centerY(x) + (seeded(i * 37) - 0.5) * 113;
    return { group, cap, tentacles, x, y, phase: seeded(i * 43) * TAU, size: 1.6 + seeded(i * 48) * 1.6 };
  });
}

function createMantas(root: THREE.Group, sphere: THREE.SphereGeometry, levelId?: LevelId) {
  if (levelId === 2 || levelId === 3) return [];
  const material = new THREE.MeshStandardMaterial({
    color: 0x61808e, emissive: 0x18333c, roughness: 0.64, side: THREE.DoubleSide,
  });
  const fin = new THREE.BufferGeometry();
  fin.setAttribute('position', new THREE.Float32BufferAttribute([
    4.7, 0, 0, 2.6, 0.1, 4.6, -2.9, 0.3, 12.9, -3.2, -0.35, 7.4, -4.7, 0, 0, -0.8, 0.6, 3.7,
  ], 3));
  fin.setIndex([0, 1, 5, 1, 2, 5, 2, 3, 5, 3, 4, 5, 4, 0, 5]);
  fin.computeVertexNormals();
  const tail = new THREE.ConeGeometry(0.42, 7.1, 6).rotateZ(Math.PI / 2);
  return [418, 879, 1427, 2400].map((baseX, i) => {
    const x = baseX * canyonLength(levelId) / 3000;
    const group = new THREE.Group();
    root.add(group);
    const body = mesh(group, sphere, material);
    body.scale.set(4.9, 1.2, 2.2);
    const tailMesh = mesh(group, tail, material);
    tailMesh.position.x = -6.7;
    const wings = [-1, 1].map((side) => {
      const wing = mesh(group, fin, material);
      wing.scale.z = side;
      return wing;
    });
    return { x, y: centerY(x) + (i % 2 === 0 ? -49 : 59), group, wings };
  });
}

function createKelp(root: THREE.Group, levelId?: LevelId) {
  if (levelId === 2 || levelId === 3) return [];
  const geometry = new THREE.BufferGeometry();
  const verts: number[] = [], indices: number[] = [];
  const rows = 11;
  for (let i = 0; i < rows; i += 1) {
    const u = i / (rows - 1);
    const width = 0.08 + Math.sin(u ** 0.8 * Math.PI) * 0.54;
    const lean = 0.08 * Math.sin(u * 6) + u * u * 0.2;
    verts.push(lean - width, u, 0, lean + width, u, 0.04 * Math.sin(u * 13));
    if (i > 0) indices.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    color: levelId === 1 ? 0x398d42 : 0x2a7965, emissive: 0x0b3825, roughness: 0.88, side: THREE.DoubleSide,
  });
  const sites = levelId === 1 ? [72, 113, 149, 179, 209, 241, 267, 300, 335, 580, 650, 810, 1180, 1470, 1540, 2110, 2640, 3110]
    : [147, 229, 312, 390, 468, 514, 561, 623, 696, 805, 923];
  return sites.map((x, i) => {
    const bounds = canyonBoundsAt(x, levelId);
    const y = levelId === 1 ? centerY(x) + (i % 2 ? 1 : -1) * (39 + i % 3 * 6)
      : i % 2 && bounds.island ? bounds.island.minY - 9 : bounds.minY + 12;
    const group = new THREE.Group();
    group.name = 'Swaying Kelp';
    group.position.set(x, FLOOR, y);
    root.add(group);
    const fronds = Array.from({ length: 6 }, (_, j) => {
      const frond = mesh(group, geometry, material);
      frond.position.set((j - 2.5) * 2.3, 0, (seeded(j + i) - 0.5) * 6);
      frond.scale.set(2.1 + seeded(j * 17 + i) * 3.5, (levelId === 1 ? 29 : 14) + seeded(j * 41 + i) * 25, 4);
      frond.rotation.y = j * 1.8;
      return frond;
    });
    return { x, y, group, fronds };
  });
}

export class MarineLifeSystem {
  private readonly root = new THREE.Group();
  private readonly schools: ReturnType<typeof createSchools>;
  private readonly octopuses: ReturnType<typeof createOctopuses>;
  private readonly jellyfish: ReturnType<typeof createJellyfish>;
  private readonly mantas: ReturnType<typeof createMantas>;
  private readonly kelp: ReturnType<typeof createKelp>;
  private readonly dummy = new THREE.Object3D();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private lastTime: number | null = null;
  private disposed = false;

  constructor(scene: THREE.Scene, private readonly levelId?: LevelId) {
    const sphere = new THREE.SphereGeometry(1, 14, 9);
    this.schools = createSchools(this.root, levelId);
    this.octopuses = createOctopuses(this.root, sphere, levelId);
    this.jellyfish = createJellyfish(this.root, levelId);
    this.mantas = createMantas(this.root, sphere, levelId);
    if (levelId === 3) sphere.dispose();
    this.kelp = createKelp(this.root, levelId);
    this.root.name = 'marine-life';
    scene.add(this.root);
  }

  getSchoolScatter(index: number): number { return this.schools[index]!.scatter; }
  getOctopusPosition(index: number): Point {
    const { x, y } = this.octopuses[index]!;
    return { x, y };
  }
  getOctopusInkAlpha(index: number): number { return this.octopuses[index]!.ink.opacity; }

  update(time: number, player: Point, boosting: boolean, pingFired: boolean, reduced: boolean, headlights = true): void {
    if (this.disposed) return;
    const reset = this.lastTime !== null && time < this.lastTime;
    const dt = reset || this.lastTime === null ? 0 : time - this.lastTime;
    this.lastTime = time;
    const t = reduced ? 0 : time;
    const { dummy } = this;
    for (const school of this.schools) {
      if (reset || reduced) school.scatter = 0;
      const distance = Math.hypot(school.x - player.x, school.y - player.y);
      school.fish.visible = distance < VISIBLE_RANGE;
      if (!reduced && distance <= 95 && (boosting || pingFired)) {
        school.scatter = Math.max(school.scatter, pingFired ? 1 : 0.68);
        school.awayX = distance > 1 ? (school.x - player.x) / distance : 1;
        school.awayY = distance > 1 ? (school.y - player.y) / distance : 0;
      } else {
        school.scatter *= Math.exp(-dt * 1.3);
      }
      if (!school.fish.visible) continue;
      school.members.forEach((fish, i) => {
        const phase = t * 0.43 + fish.phase;
      const scatter = school.scatter + (this.levelId === 1 && !reduced ? 0.12 * (1 + Math.sin(t * 3 + i)) : 0);
        const x = school.x + Math.sin(phase) * (fish.radius + scatter * 19) + school.awayX * scatter * 13;
        const z = (school.road?.(x) ?? school.y) + Math.cos(phase) * (fish.depth + scatter * 11) + school.awayY * scatter * 12;
        const bounds = canyonBoundsAt(x, this.levelId);
        let { minY, maxY } = bounds;
        if (bounds.island && school.road) {
          if (school.road(x) < bounds.island.minY) maxY = bounds.island.minY;
          else minY = bounds.island.maxY;
        }
        dummy.position.set(x, fish.elevation + Math.sin(phase * 2.3) * 3 + scatter * (i % 7), clamp(z, minY + 4, maxY - 4));
        dummy.rotation.set(0, Math.atan2(Math.sin(phase) * fish.depth, Math.cos(phase) * fish.radius), Math.sin(phase * 3) * 0.18);
        dummy.scale.setScalar(fish.size);
        dummy.updateMatrix();
        school.fish.setMatrixAt(i, dummy.matrix);
      });
      school.fish.instanceMatrix.needsUpdate = true;
    }
    for (const octopus of this.octopuses) {
      if (reset || reduced) {
        octopus.inkAt = -Infinity;
        octopus.lit = false;
      }
      const dx = octopus.x - player.x, dz = octopus.y - player.y;
      const distance = Math.hypot(dx, dz);
      const lit = !reduced && headlights && dx >= -2 && Math.abs(dz) <= 8 + dx * 0.8 && distance <= 33;
      if (!reduced && ((pingFired && distance < 125) || (lit && !octopus.lit))) octopus.inkAt = time;
      octopus.lit = lit;
      const age = time - octopus.inkAt;
      const ink = Math.max(0, 1 - age / INK_DURATION);
      octopus.ink.opacity = 0.61 * ink * ink;
      octopus.head.visible = distance < VISIBLE_RANGE;
      octopus.cloud.visible = octopus.head.visible && octopus.ink.opacity > 0.01;
      if (!octopus.head.visible) continue;
      const recoil = 5 * Math.exp(-age * 1.8);
      octopus.head.position.set(octopus.x + recoil, octopus.elevation + recoil * 0.5, octopus.y);
      octopus.cloud.position.set(octopus.x - 5, octopus.elevation + 1 + (1 - ink) * 10, octopus.y + (1 - ink) * 7);
      octopus.cloud.scale.setScalar(7 + (1 - ink) * 27);
      this.poseArms(octopus.arms, t, recoil);
    }
    for (const [i, jelly] of this.jellyfish.entries()) {
      jelly.group.visible = Math.hypot(jelly.x - player.x, jelly.y - player.y) < VISIBLE_RANGE;
      if (!jelly.group.visible) continue;
      const wave = t * 1.7 + jelly.phase;
      const pulse = Math.sin(wave);
      jelly.group.position.set(jelly.x + Math.sin(wave * 0.36) * 5, -4 + (i % 6) * 5 + Math.sin(wave * 0.55) * 6, jelly.y);
      jelly.group.scale.setScalar(jelly.size);
      jelly.cap.scale.set(1 + pulse * 0.16, 0.83 - pulse * 0.2, 1 + pulse * 0.16);
      jelly.tentacles.rotation.z = 0.13 * Math.sin(wave - 0.65);
    }
    for (const [i, manta] of this.mantas.entries()) {
      manta.group.visible = Math.hypot(manta.x - player.x, manta.y - player.y) < VISIBLE_RANGE;
      if (!manta.group.visible) continue;
      const phase = t * 0.29 + i * 1.9;
      manta.group.position.set(manta.x + 21 * Math.sin(phase), 32 + 4 * Math.cos(phase * 2), manta.y + 13 * Math.cos(phase));
      manta.group.rotation.y = Math.atan2(13 * Math.sin(phase), 21 * Math.cos(phase));
      manta.wings.forEach((wing, side) => { wing.rotation.x = (side ? 1 : -1) * 0.38 * Math.sin(t * 1.45 + i); });
    }
    for (const kelp of this.kelp) {
      kelp.group.visible = Math.hypot(kelp.x - player.x, kelp.y - player.y) < VISIBLE_RANGE;
      if (!kelp.group.visible) continue;
      kelp.fronds.forEach((frond, i) => {
        frond.rotation.z = (i - 2.5) * 0.15 + 0.22 * Math.sin(t * 1.3 + i + kelp.x);
        frond.rotation.x = 0.12 * Math.cos(t * 0.86 + i);
      });
    }
  }

  private poseArms(arms: THREE.InstancedMesh, t: number, recoil: number): void {
    const { dummy, from, to, direction } = this;
    for (let arm = 0; arm < ARM_COUNT; arm += 1) {
      const angle = arm / ARM_COUNT * TAU;
      from.set(Math.cos(angle) * 2.5, 0.3, Math.sin(angle) * 2.5);
      for (let segment = 0; segment < ARM_SEGMENTS; segment += 1) {
        const u = (segment + 1) / ARM_SEGMENTS;
        const wave = Math.sin(t * 2.2 + angle * 2 + u * 5);
        const heading = angle + u * wave * 0.26;
        const length = 2.5 + u * (12 - recoil * 0.78);
        to.set(Math.cos(heading) * length, 0.3 - u * 12 + wave * u * 2.7, Math.sin(heading) * length);
        direction.subVectors(to, from);
        const height = direction.length();
        const radius = 1.17 - segment * 0.14;
        dummy.position.copy(from).addScaledVector(direction, 0.5);
        dummy.quaternion.setFromUnitVectors(UP, direction.normalize());
        dummy.scale.set(radius, height + 0.38, radius);
        dummy.updateMatrix();
        arms.setMatrixAt(arm * ARM_SEGMENTS + segment, dummy.matrix);
        from.copy(to);
      }
    }
    arms.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeSceneGraph(this.root);
    this.root.removeFromParent();
  }
}
