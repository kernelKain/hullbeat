import * as THREE from 'three';
import type { LevelId } from '../../engine/campaign';

export interface ProceduralTextureSet {
  map: THREE.DataTexture;
  bumpMap: THREE.DataTexture;
  dispose: () => void;
}

function hash2d(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise(u: number, v: number, period: number, seed: number): number {
  const x = ((u % period) + period) % period;
  const y = ((v % period) + period) % period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix1 = (ix + 1) % period;
  const iy1 = (iy + 1) % period;
  const n00 = hash2d(ix, iy, seed);
  const n10 = hash2d(ix1, iy, seed);
  const n01 = hash2d(ix, iy1, seed);
  const n11 = hash2d(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function fbmTile(u: number, v: number, seed: number): number {
  return (
    valueNoise(u * 4, v * 4, 4, seed) * 0.5 +
    valueNoise(u * 8, v * 8, 8, seed + 17) * 0.28 +
    valueNoise(u * 16, v * 16, 16, seed + 41) * 0.14 +
    valueNoise(u * 32, v * 32, 32, seed + 79) * 0.08
  );
}

function makeRepeatTexture(data: Uint8Array, size: number, repeatX: number, repeatY: number, isColor: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createBasaltTextureSet(levelId?: LevelId): ProceduralTextureSet {
  const size = 128;
  const colorData = new Uint8Array(size * size * 4);
  const bumpData = new Uint8Array(size * size * 4);
  const [red, green, blue] = levelId === 1 ? [1.08, 1.02, 0.77] : levelId === 3 ? [0.68, 0.55, 0.61] : [0.88, 0.98, 1.04];

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const strata = 0.5 + 0.5 * Math.sin(v * Math.PI * 12 + Math.sin(v * Math.PI * 4) * 1.4);
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const n = fbmTile(u, v, 3);
      const ridge = 1 - Math.abs(fbmTile(u + 0.37, v + 0.19, 11) * 2 - 1);
      const crevice = Math.pow(ridge, 2.4);
      const h = Math.max(0, Math.min(1, n * 0.58 + strata * 0.22 + crevice * 0.28));

      const idx = (y * size + x) * 4;
      // Rich sculpted abyssal rock luminance so biome lighting & color tinting pop cleanly
      const base = Math.round(92 + h * 118);
      const mineralTint = crevice > 0.72 ? 22 : 0;
      colorData[idx] = Math.min(255, Math.round(base * red));
      colorData[idx + 1] = Math.min(255, Math.round(base * green + mineralTint));
      colorData[idx + 2] = Math.min(255, Math.round(base * blue + mineralTint));
      colorData[idx + 3] = 255;

      const bump = Math.round(h * 255);
      bumpData[idx] = bump;
      bumpData[idx + 1] = bump;
      bumpData[idx + 2] = bump;
      bumpData[idx + 3] = 255;
    }
  }

  const map = makeRepeatTexture(colorData, size, 18, 3, true);
  const bumpMap = makeRepeatTexture(bumpData, size, 18, 3, false);
  return {
    map,
    bumpMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
    },
  };
}

export function createHullMetalTextureSet(): ProceduralTextureSet {
  const size = 128;
  const colorData = new Uint8Array(size * size * 4);
  const bumpData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const brush = valueNoise(u * 6, v * 32, 32, 5);
      const panelX = x % 32;
      const panelY = y % 32;
      const isSeam = panelX === 0 || panelY === 0 || panelX === 31 || panelY === 31;
      const dxRivet = Math.min(Math.abs(panelX - 4), Math.abs(panelX - 27));
      const dyRivet = Math.min(Math.abs(panelY - 4), Math.abs(panelY - 27));
      const isRivet = dxRivet * dxRivet + dyRivet * dyRivet <= 2.2;

      let height = 0.56 + (brush - 0.5) * 0.14;
      if (isSeam) height = 0.16;
      else if (isRivet) height = 0.96;

      const idx = (y * size + x) * 4;
      const tone = Math.round(115 + height * 112);
      colorData[idx] = Math.round(tone * 0.86);
      colorData[idx + 1] = Math.round(tone * 0.97);
      colorData[idx + 2] = tone;
      colorData[idx + 3] = 255;

      const bump = Math.round(height * 255);
      bumpData[idx] = bump;
      bumpData[idx + 1] = bump;
      bumpData[idx + 2] = bump;
      bumpData[idx + 3] = 255;
    }
  }

  const map = makeRepeatTexture(colorData, size, 4, 2, true);
  const bumpMap = makeRepeatTexture(bumpData, size, 4, 2, false);
  return {
    map,
    bumpMap,
    dispose: () => {
      map.dispose();
      bumpMap.dispose();
    },
  };
}
