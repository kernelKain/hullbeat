import { afterEach, expect, it, vi } from 'vitest';
import { startCameraPump } from './cameraCapture';

afterEach(() => vi.unstubAllGlobals());

function makeFrame(center: number, edge: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(16 * 16 * 4);
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const light = x >= 4 && x < 12 && y >= 4 && y < 12 ? center : edge;
      rgba.set([light, light, light, 255], (y * 16 + x) * 4);
    }
  }
  return rgba;
}

async function setupCamera(pixels: Uint8ClampedArray, modes = ['manual', 'continuous'], current = 'manual') {
  const applyConstraints = vi.fn(async () => { throw new Error('unsupported'); });
  const track = {
    getCapabilities: () => ({ exposureMode: modes }),
    getSettings: () => ({ exposureMode: current }),
    applyConstraints,
    stop: vi.fn(),
  };
  let nextFrame: FrameRequestCallback = () => {};
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }) },
  });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels }) }) }),
  });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});

  const onLowLightChange = vi.fn();
  const onFrameBuffer = vi.fn(async (_rgba: ArrayBuffer) => {});
  const options = {
    videoEl: { videoWidth: 16, videoHeight: 16, readyState: 2, play: async () => {} } as HTMLVideoElement,
    onFrameBuffer,
    onLowLightChange,
    onError: vi.fn(),
  };
  const pump = await startCameraPump(options);
  const advance = async (nowMs: number) => {
    nextFrame(nowMs);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  return {
    advance,
    applyConstraints,
    onFrameBuffer,
    onLowLightChange,
    setPixels: (rgba: Uint8ClampedArray) => { pixels = rgba; },
    stop: pump.stop,
    track,
  };
}

it('requests auto exposure once in low light and keeps pushing raw pixels after rejection', async () => {
  let pixels = makeFrame(30, 210);
  const { advance, applyConstraints, onFrameBuffer, onLowLightChange, setPixels, stop, track } =
    await setupCamera(pixels);

  try {
    await advance(500);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);
    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ exposureMode: 'continuous' }] });
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));

    pixels = makeFrame(120, 25);
    setPixels(pixels);
    await advance(550);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));

    pixels = makeFrame(65, 210);
    setPixels(pixels);
    await advance(1000);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);

    pixels = makeFrame(120, 25);
    setPixels(pixels);
    await advance(1500);
    expect(onLowLightChange.mock.calls).toEqual([[true], [false]]);
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));

    await advance(2000);
    expect(onLowLightChange).toHaveBeenCalledTimes(2);

    pixels = makeFrame(25, 210);
    setPixels(pixels);
    await advance(2500);
    expect(onLowLightChange.mock.calls).toEqual([[true], [false], [true]]);
    expect(applyConstraints).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
  expect(track.stop).toHaveBeenCalledOnce();
});

it.each([
  { light: 120, modes: ['continuous'], current: 'manual' },
  { light: 25, modes: ['manual'], current: 'manual' },
  { light: 25, modes: ['continuous'], current: 'continuous' },
])('does not request auto exposure for luma $light with $modes and $current exposure', async ({ light, modes, current }) => {
  const pixels = makeFrame(light, 25);
  const { advance, applyConstraints, onFrameBuffer, stop } = await setupCamera(pixels, modes, current);

  try {
    await advance(500);
    expect(applyConstraints).not.toHaveBeenCalled();
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));
  } finally {
    stop();
  }
});
