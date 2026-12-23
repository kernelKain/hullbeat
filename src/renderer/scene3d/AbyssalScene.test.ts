import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraPose, isWebGLAvailable, sectorFogDensity, sonarWaveProgress, toWorldPosition } from './AbyssalScene';

afterEach(() => vi.unstubAllGlobals());

describe('AbyssalScene helpers', () => {
  it('maps forward to +X, lateral to +Z, and elevation to +Y', () => {
    expect(toWorldPosition({ x: 560, y: -31 }, -24)).toEqual([560, -24, -31]);
    expect(toWorldPosition({ x: 3000, y: 16 })).toEqual([3000, 0, 16]);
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
});
