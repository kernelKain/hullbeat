import { afterEach, expect, it, vi } from 'vitest';
import { startCameraPump } from './cameraCapture';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

async function setupCamera(pixels: Uint8ClampedArray, modes = ['manual', 'continuous'], current = 'manual', hasVideoCallback = true) {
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
  const scheduleRenderFrame = vi.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  const scheduleVideoFrame = vi.fn((callback: VideoFrameRequestCallback) => {
    nextFrame = (time) => callback(time, {} as VideoFrameCallbackMetadata);
    return 2;
  });
  const cancelVideoFrame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', scheduleRenderFrame);
  vi.stubGlobal('cancelAnimationFrame', () => {});

  const onLowLightChange = vi.fn();
  const onLightStats = vi.fn();
  const onFrameBuffer = vi.fn(async (_rgba: ArrayBuffer) => {});
  const options = {
    videoEl: {
      videoWidth: 16, videoHeight: 16, readyState: 2, play: async () => {},
      ...(hasVideoCallback && { requestVideoFrameCallback: scheduleVideoFrame, cancelVideoFrameCallback: cancelVideoFrame }),
    } as unknown as HTMLVideoElement,
    onFrameBuffer,
    onLowLightChange,
    onLightStats,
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
    cancelVideoFrame,
    onFrameBuffer,
    onLowLightChange,
    onLightStats,
    scheduleRenderFrame,
    scheduleVideoFrame,
    setPreset: pump.setPreset,
    setPixels: (rgba: Uint8ClampedArray) => { pixels = rgba; },
    stop: pump.stop,
    track,
  };
}

it('pushes decoded video frames without scheduling an animation frame and reports their cadence', async () => {
  const { advance, cancelVideoFrame, onFrameBuffer, onLightStats, scheduleRenderFrame, scheduleVideoFrame, stop } =
    await setupCamera(makeFrame(120, 25));
  try {
    expect(scheduleVideoFrame).toHaveBeenCalledOnce();
    for (let frame = 0; frame <= 15; frame += 1) await advance(100 + frame * (1000 / 30));
    expect(onFrameBuffer).toHaveBeenCalledTimes(16);
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({ pushFps: 30 }));
    expect(scheduleRenderFrame).not.toHaveBeenCalled();
  } finally {
    stop();
  }
  expect(cancelVideoFrame).toHaveBeenCalledWith(2);
  await advance(700);
  expect(onFrameBuffer).toHaveBeenCalledTimes(16);
});

it('uses a 33 ms interval without video callbacks and cancels it on stop', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const { onFrameBuffer, onLightStats, scheduleRenderFrame, stop } =
    await setupCamera(makeFrame(120, 25), [], 'manual', false);
  try {
    await vi.advanceTimersByTimeAsync(32);
    expect(onFrameBuffer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onFrameBuffer).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(33 * 16);
    expect(onFrameBuffer).toHaveBeenCalledTimes(17);
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({ pushFps: 30 }));
    expect(scheduleRenderFrame).not.toHaveBeenCalled();
  } finally {
    stop();
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(onFrameBuffer).toHaveBeenCalledTimes(17);
});

it('requests auto exposure once in low light and keeps pushing frames after rejection', async () => {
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
    expect(onFrameBuffer).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), 16, 16, expect.any(Number));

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

it('reports backlighting, improves the SDK frame without altering the source, and honors raw mode', async () => {
  const pixels = makeFrame(36, 238);
  const { advance, onFrameBuffer, onLightStats, setPreset, stop } = await setupCamera(pixels);
  try {
    await advance(500);
    for (let now = 1000; now <= 6000; now += 500) await advance(now);
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({
      backlit: true, luma: 36, bgLuma: 238, statusLabel: 'BACKLIT · SHADOW LIFT ON',
    }));
    const output = new Uint8ClampedArray(onFrameBuffer.mock.lastCall![0]);
    const center = (8 * 16 + 8) * 4;
    expect(output[center]).toBeGreaterThan(68);
    expect(output[0]).toBeLessThanOrEqual(248);
    expect(pixels[center]).toBe(36);
    expect(pixels[0]).toBe(238);

    setPreset('raw');
    await advance(6500);
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({
      gain: 1, statusLabel: 'BACKLIT · USE FRONT LIGHT',
    }));
  } finally {
    stop();
  }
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
