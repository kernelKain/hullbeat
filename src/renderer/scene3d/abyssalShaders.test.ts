import { describe, expect, it } from 'vitest';
import {
  BloomPerformanceGovernor,
  createCausticFloorMaterial,
  createListeningGateMaterial,
  createVolumetricBeamMaterial,
} from './abyssalShaders';
import { createBasaltTextureSet, createHullMetalTextureSet } from './proceduralTextures';

describe('Phase M procedural textures, GLSL shaders, and bloom governor', () => {
  it('constructs procedural basalt and hull metal texture sets safely even in headless Node', () => {
    const basalt = createBasaltTextureSet();
    const hull = createHullMetalTextureSet();
    expect(basalt.map).toBeTruthy();
    expect(basalt.bumpMap).toBeTruthy();
    expect(hull.map).toBeTruthy();
    expect(hull.bumpMap).toBeTruthy();
    basalt.dispose();
    hull.dispose();
  });

  it('builds custom GLSL shader materials with expected reactive uniforms', () => {
    const caustic = createCausticFloorMaterial();
    const beam = createVolumetricBeamMaterial(0x8ff8f0, 0.24);
    const gate = createListeningGateMaterial();

    expect(caustic.uniforms.uTime.value).toBe(0);
    expect(caustic.uniforms.uSectorMix.value).toBe(0);
    expect(beam.uniforms.uOpacity.value).toBeCloseTo(0.24);
    expect(gate.uniforms.uSync.value).toBe(0);
    expect(gate.uniforms.uUnlocked.value).toBe(0);

    caustic.dispose();
    beam.dispose();
    gate.dispose();
  });

  it('disables bloom automatically under reduced motion or sustained slow frames', () => {
    const gov = new BloomPerformanceGovernor();
    expect(gov.shouldUseBloom(false)).toBe(true);
    expect(gov.shouldUseBloom(true)).toBe(false);

    gov.recordFrameMs(23);
    expect(gov.shouldUseBloom(false)).toBe(true);
    for (let i = 0; i < 40; i += 1) gov.recordFrameMs(23);
    expect(gov.shouldUseBloom(false)).toBe(false);
  });
});
