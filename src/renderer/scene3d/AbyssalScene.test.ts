import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CANYON_FORKS, canyonBoundsAt } from '../../engine/canyonNetwork';
import { createWorldFeatures } from '../../engine/stealthEngine';
import { buildLevelEnvironment } from './levelEnvironment';
import { disposeSceneGraph, scheduleContextRelease } from './sceneResources';
import {
  AutoResolutionScaler, boostFov, cameraPose, createSeamountGeometry, headlightIntensity, isWebGLAvailable, sectorBiomePalette, sectorFogDensity,
  sonarWaveProgress, toWorldPosition,
} from './AbyssalScene';

afterEach(() => vi.unstubAllGlobals());

describe('AbyssalScene campaign environments', () => {
  it('builds ordered fog densities, distinct lighting rigs and landmarks that match obstacle altitude', () => {
    const signature = ([1, 2, 3] as const).map((id) => {
      const scene = new THREE.Scene();
      const world = buildLevelEnvironment(scene, id);
      const labels = [['Coral Arch', 'Warm Surface Sunbeams'], ['Fractured Ship Bow', 'Cargo Gantry'], ['Obsidian Stalactite', 'Magma Vent', 'Lava River']][id - 1]!;
      for (const label of labels) expect(scene.getObjectByName(label)).toBeDefined();
      const obstacles = createWorldFeatures(id).rockPillars.filter(obstacle => obstacle.halfHeight !== undefined);
      expect(obstacles.length).toBeGreaterThan(1);
      for (const obstacle of obstacles) {
        const mesh = world.landmarks.get(obstacle.id);
        expect(mesh?.position.toArray()).toEqual([obstacle.x, obstacle.z, obstacle.y]);
        expect(mesh?.children.length).toBeGreaterThan(1);
      }
      let pointLights = 0;
      scene.traverse((obj) => { if (obj instanceof THREE.PointLight) pointLights += 1; });
      expect(pointLights).toBe(0);
      const output = [world.theme.palette.fogHex, world.theme.density, world.hemi.color.getHex(), world.key.color.getHex()];
      disposeSceneGraph(scene);
      return output;
    });
    for (const column of [0, 1, 2, 3]) expect(new Set(signature.map(row => row[column])).size).toBe(3);
    expect(signature.map(row => row[1])).toEqual(signature.map(row => row[1]).sort((a, b) => a! - b!));
  });

  it('disposes shared resources once during repeated level changes and skips context loss on a reused canvas', async () => {
    for (const id of [1, 2, 3, 1] as const) {
      const scene = new THREE.Scene();
      const world = buildLevelEnvironment(scene, id);
      const mesh = [...world.landmarks.values()][0]!.children.find(child => child instanceof THREE.Mesh) as THREE.Mesh;
      const material = mesh.material as THREE.MeshStandardMaterial;
      expect(material.map).toBeInstanceOf(THREE.Texture);
      const dispose = [mesh.geometry, material, material.map!].map(resource => vi.spyOn(resource, 'dispose'));
      scene.add(new THREE.Mesh(mesh.geometry, material));
      disposeSceneGraph(scene);
      expect(scene.children).toHaveLength(0);
      for (const released of dispose) expect(released).toHaveBeenCalledOnce();
    }
    const reused = vi.fn(), retired = vi.fn();
    const canvas = {} as HTMLCanvasElement;
    scheduleContextRelease(canvas, reused);
    scheduleContextRelease(canvas, null);
    scheduleContextRelease({} as HTMLCanvasElement, retired);
    await Promise.resolve();
    expect(reused).not.toHaveBeenCalled();
    expect(retired).toHaveBeenCalledOnce();
  });
});

describe('AbyssalScene helpers', () => {
  it('maps forward to +X, lateral to +Z, and elevation to +Y', () => {
    expect(toWorldPosition({ x: 560, y: -31 }, -24)).toEqual([560, -24, -31]);
    expect(toWorldPosition({ x: 3000, y: 16 })).toEqual([3000, 0, 16]);
  });

  it('builds seamount meshes that meet the engine footprint at dive depth and rise above it', () => {
    for (const fork of CANYON_FORKS) {
      const geo = createSeamountGeometry(fork);
      const positions = geo.getAttribute('position');
      const mid = (fork.startX + fork.endX) / 2;
      const island = canyonBoundsAt(mid).island!;
      let top = -Infinity;
      const edges: number[] = [];
      for (let i = 0; i < positions.count; i += 1) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        expect(Number.isFinite(y)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(fork.startX);
        expect(x).toBeLessThanOrEqual(fork.endX);
        if (x !== mid) continue;
        top = Math.max(top, y);
        if (y === 0) edges.push(z);
      }
      expect(edges).toHaveLength(2);
      expect(Math.min(...edges)).toBeCloseTo(island.minY, 3);
      expect(Math.max(...edges)).toBeCloseTo(island.maxY, 3);
      expect(top).toBeGreaterThan(25);
      expect(geo.index?.count).toBeGreaterThan(1000);
      geo.dispose();
    }
  });

  it('makes the fog denser in deeper sectors', () => {
    expect(([1, 2, 3] as const).map(sectorFogDensity)).toEqual([0.0038, 0.0048, 0.0062]);
  });

  it('positions the chase camera behind the sub facing forward', () => {
    expect(cameraPose({ x: 320, y: -45 }, 'chase')).toEqual({
      position: [276, 17, -45], target: [415, -2, -45],
    });
  });

  it('positions the cockpit camera at the nose, looking down the trench', () => {
    expect(cameraPose({ x: 320, y: -45 }, 'cockpit')).toEqual({
      position: [330, 2.5, -45], target: [460, -1, -45],
    });
  });

  it('moves the submarine and camera in world altitude and pitches the cockpit view', () => {
    const sub = { x: 320, y: -45, z: 12 };
    expect(toWorldPosition(sub)).toEqual([320, 12, -45]);
    expect(cameraPose(sub, 'chase').position).toEqual([276, 29, -45]);
    expect(cameraPose(sub, 'cockpit', 0.25)).toEqual({
      position: [330, 14.5, -45], target: [460, 26, -45],
    });
  });

  it('measures sonar travel over four seconds of simulation time and hides expired pings', () => {
    expect(sonarWaveProgress(0, 0)).toBeNull();
    expect(sonarWaveProgress(3000, 7000)).toBe(0);
    expect(sonarWaveProgress(5000, 7000)).toBe(0.5);
    expect(sonarWaveProgress(6999, 7000)).toBeCloseTo(1);
    expect(sonarWaveProgress(7000, 7000)).toBeNull();
    expect(sonarWaveProgress(0, NaN)).toBeNull();
  });

  it('safely falls back without a DOM or if WebGL context creation throws', () => {
    vi.stubGlobal('document', undefined);
    expect(isWebGLAvailable()).toBe(false);
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => { throw new Error('GPU unavailable'); } }) });
    expect(isWebGLAvailable()).toBe(false);
  });

  it('requires WebGL 2 and releases a successful probe context', () => {
    const loseContext = vi.fn();
    const getContext = vi.fn((name: string) => name === 'webgl2' ? { getExtension: () => ({ loseContext }) } : null);
    vi.stubGlobal('document', { createElement: () => ({ getContext }) });
    expect(isWebGLAvailable()).toBe(true);
    expect(getContext.mock.calls[0]?.[0]).toBe('webgl2');
    expect(loseContext).toHaveBeenCalledOnce();
  });

  it('interpolates distinct 3-sector biome palettes across Twilight Shelf, Shipwreck Narrows, and Volcanic Hadal Gate', () => {
    const s1 = sectorBiomePalette(400);
    const s2 = sectorBiomePalette(1500);
    const s3 = sectorBiomePalette(2500);
    const blend = sectorBiomePalette(1000);
    expect(s1.fogHex).not.toBe(s2.fogHex);
    expect(s2.fogHex).not.toBe(s3.fogHex);
    expect(s1.wireHex).toBe(0x4fffb0);
    expect(s2.wireHex).toBe(0xffb84d);
    expect(s3.wireHex).toBe(0xff5c5c);
    // Boundary blend is smoothly intermediate, not a hard jump to either extreme
    expect(blend.fogHex).not.toBe(s1.fogHex);
    expect(blend.fogHex).not.toBe(s2.fogHex);
  });

  it('scales headlight intensity safely during brownout flicker and widens FOV on flank boost', () => {
    expect(headlightIntensity(1600, 1)).toBe(1600);
    expect(headlightIntensity(1600, 0.25)).toBe(400);
    expect(headlightIntensity(1600, 0)).toBe(240);
    expect(headlightIntensity(1600, 3)).toBe(1600);

    expect(boostFov(false, false)).toBe(62);
    expect(boostFov(true, false)).toBe(72);
    expect(boostFov(true, true)).toBe(62);
  });

  it('AutoResolutionScaler steps down 3D resolution when frame time stays above 22ms and recovers under 14ms', () => {
    const scaler = new AutoResolutionScaler();
    expect(scaler.getScale()).toBe(1);
    for (let i = 0; i < 60; i += 1) scaler.recordFrameMs(30);
    expect(scaler.getScale()).toBeLessThan(1);
    const lowered = scaler.getScale();
    for (let i = 0; i < 350; i += 1) scaler.recordFrameMs(10);
    expect(scaler.getScale()).toBeGreaterThan(lowered);
  });
});
