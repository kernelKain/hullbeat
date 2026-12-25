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

async function setupCamera(pixels: Uint8ClampedArray, modes = ['manual', 'continuous'], current = 'manual', focusMode: string[] = []) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const applyConstraints = vi.fn(async () => { throw new Error('unsupported'); });
  const track = {
    getCapabilities: () => ({ exposureMode: modes, focusMode }),
    getSettings: () => ({ exposureMode: current }),
    applyConstraints,
    stop: vi.fn(),
    label: 'Webcam (0bda:5570)',
  };
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }) },
  });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels }) }) }),
  });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  const scheduleRenderFrame = vi.fn(() => 1);
  vi.stubGlobal('requestAnimationFrame', scheduleRenderFrame);
  vi.stubGlobal('cancelAnimationFrame', () => {});

  const onLowLightChange = vi.fn();
  const onLightStats = vi.fn();
  const onFrameBuffer = vi.fn(async (_rgba: ArrayBuffer) => {});
  const connectFramePort = vi.fn();
  const onError = vi.fn();
  const holdFrameRate = vi.fn(async (_label: string) => true);
  const pump = await startCameraPump({
    videoEl: { videoWidth: 16, videoHeight: 16, readyState: 2, play: async () => {} } as unknown as HTMLVideoElement,
    onFrameBuffer,
    onLowLightChange,
    onLightStats,
    holdFrameRate,
    connectFramePort,
    onError,
  });

  return {
    advanceBy: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
    applyConstraints,
    connectFramePort,
    onError,
    holdFrameRate,
    onFrameBuffer,
    onLightStats,
    onLowLightChange,
    ready: pump.ready,
    scheduleRenderFrame,
    setPreset: pump.setPreset,
    setPixels: (rgba: Uint8ClampedArray) => { pixels = rgba; },
    stop: pump.stop,
    track,
  };
}

it('pushes at a steady drift-free 30 fps without scheduling animation frames and stops cleanly', async () => {
  const { advanceBy, onFrameBuffer, onLightStats, scheduleRenderFrame, stop } =
    await setupCamera(makeFrame(120, 25));
  try {
    await advanceBy(1000);
    expect(onFrameBuffer).toHaveBeenCalledTimes(30);
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({ pushFps: 30 }));
    expect(scheduleRenderFrame).not.toHaveBeenCalled();
  } finally {
    stop();
  }
  await advanceBy(300);
  expect(onFrameBuffer).toHaveBeenCalledTimes(30);
});

it('sustains 30 fps over multi-second runs without phase-beating drops', async () => {
  const { advanceBy, onFrameBuffer, onLightStats, stop } = await setupCamera(makeFrame(120, 25), [], 'manual');
  try {
    await advanceBy(5000);
    expect(onFrameBuffer).toHaveBeenCalledTimes(150);
    expect(onLightStats).toHaveBeenLastCalledWith(expect.objectContaining({ pushFps: 30 }));
  } finally {
    stop();
  }
});

it('retries getUserMedia without strict min frameRate when driver rejects OverconstrainedError', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const track = { getCapabilities: () => ({}), getSettings: () => ({}), applyConstraints: vi.fn(), stop: vi.fn() };
  const getUserMedia = vi.fn()
    .mockRejectedValueOnce(new DOMException('fps', 'OverconstrainedError'))
    .mockResolvedValueOnce({ getVideoTracks: () => [track], getTracks: () => [track] });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: makeFrame(120, 25) }) }) }),
  });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  const pump = await startCameraPump({
    videoEl: { videoWidth: 16, videoHeight: 16, readyState: 2, play: async () => {} } as unknown as HTMLVideoElement,
    onFrameBuffer: vi.fn(async () => {}),
    onLowLightChange: vi.fn(),
    onError: vi.fn(),
  });
  pump.stop();
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  expect(getUserMedia.mock.calls[0]![0]).toMatchObject({ video: { frameRate: { ideal: 30, min: 25, max: 30 } } });
  expect(getUserMedia.mock.calls[1]![0]).toMatchObject({ video: { frameRate: { ideal: 30 } } });
});

it('tunes supported optics at startup even in normal light', async () => {
  const { advanceBy, applyConstraints, stop } = await setupCamera(makeFrame(125, 125), ['continuous'], 'manual', ['continuous']);
  try {
    await advanceBy(100);
    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ focusMode: 'continuous' }] });
    expect(applyConstraints).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it('requests auto exposure once in low light and keeps pushing frames after rejection', async () => {
  let pixels = makeFrame(30, 210);
  const { advanceBy, applyConstraints, onFrameBuffer, onLowLightChange, setPixels, stop, track } =
    await setupCamera(pixels);

  try {
    await advanceBy(34);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);
    expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ exposureMode: 'continuous' }] });
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));

    pixels = makeFrame(120, 25);
    setPixels(pixels);
    await advanceBy(66);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);

    pixels = makeFrame(65, 210);
    setPixels(pixels);
    await advanceBy(500);
    expect(onLowLightChange.mock.calls).toEqual([[true]]);

    pixels = makeFrame(120, 25);
    setPixels(pixels);
    await advanceBy(500);
    expect(onLowLightChange.mock.calls).toEqual([[true], [false]]);

    await advanceBy(500);
    expect(onLowLightChange).toHaveBeenCalledTimes(2);

    pixels = makeFrame(25, 210);
    setPixels(pixels);
    await advanceBy(500);
    expect(onLowLightChange.mock.calls).toEqual([[true], [false], [true]]);
    expect(applyConstraints).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
  expect(track.stop).toHaveBeenCalledOnce();
});

it('reports backlighting, improves the SDK frame without altering the source, and honors raw mode', async () => {
  const pixels = makeFrame(36, 238);
  const { advanceBy, onFrameBuffer, onLightStats, setPreset, stop } = await setupCamera(pixels);
  try {
    await advanceBy(6000);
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
    await advanceBy(600);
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
  const { advanceBy, applyConstraints, onFrameBuffer, stop } = await setupCamera(pixels, modes, current);

  try {
    await advanceBy(34);
    expect(applyConstraints).not.toHaveBeenCalled();
    expect(onFrameBuffer).toHaveBeenLastCalledWith(pixels.buffer, 16, 16, expect.any(Number));
  } finally {
    stop();
  }
});

function stubWorker() {
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: (_event: { data: unknown }) => {}, onerror: () => {} };
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  vi.stubGlobal('MediaStreamTrackProcessor', class { readable = new ReadableStream(); });
  return { worker, send: (data: unknown) => worker.onmessage({ data }) };
}

it('leaves capture to the worker, relays its reports and terminates it on stop', async () => {
  const { worker, send } = stubWorker();
  const { advanceBy, connectFramePort, onFrameBuffer, onLightStats, onLowLightChange, ready, setPreset, stop } =
    await setupCamera(makeFrame(0, 0));
  expect(connectFramePort).toHaveBeenCalledOnce();
  expect(worker.postMessage.mock.calls[0]![0]).toMatchObject({ type: 'start', preset: 'auto' });
  send({ type: 'report', dim: true, stats: { pushFps: 30 } });
  expect(onLightStats).toHaveBeenCalledWith({ pushFps: 30 });
  expect(onLowLightChange).toHaveBeenCalledWith(true);
  send({ type: 'rate', medianGapUs: 33_333 });
  await expect(ready).resolves.toBe(true);
  setPreset('raw');
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'preset', preset: 'raw' }, []);
  await advanceBy(500);
  expect(onFrameBuffer).not.toHaveBeenCalled();
  stop();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('holds a slow webcam once and accepts it when the frame rate recovers', async () => {
  const { send } = stubWorker();
  const { advanceBy, holdFrameRate, ready, stop } = await setupCamera(makeFrame(0, 0));
  send({ type: 'rate', medianGapUs: 50_000 });
  await advanceBy(1);
  send({ type: 'rate', medianGapUs: 50_000 });
  send({ type: 'rate', medianGapUs: 33_333 });
  await expect(ready).resolves.toBe(true);
  expect(holdFrameRate.mock.calls).toEqual([['Webcam (0bda:5570)']]);
  stop();
});

it.each([['the hold is unavailable', false], ['the hold does not help', true]])(
  'reports a camera that stays below 25 fps when %s', async (_label, held) => {
    const { send } = stubWorker();
    const { advanceBy, holdFrameRate, ready, stop } = await setupCamera(makeFrame(0, 0));
    holdFrameRate.mockResolvedValue(held);
    for (let i = 0; i < 6; i += 1) {
      send({ type: 'rate', medianGapUs: 50_000 });
      await advanceBy(1);
    }
    await expect(ready).resolves.toBe(false);
    stop();
  });

it('does not wait forever for a camera that sends no frames', async () => {
  stubWorker();
  const { advanceBy, ready, stop } = await setupCamera(makeFrame(0, 0));
  await advanceBy(10_000);
  await expect(ready).resolves.toBe(false);
  stop();
});

it('falls back to canvas capture if the worker fails before sending a frame, but reports a later failure', async () => {
  const early = stubWorker();
  const first = await setupCamera(makeFrame(120, 25));
  early.send({ type: 'failed', started: false, message: 'unsupported' });
  await first.advanceBy(1000);
  expect(first.onFrameBuffer.mock.calls.length).toBeGreaterThanOrEqual(29);
  first.stop();

  const late = stubWorker();
  const second = await setupCamera(makeFrame(120, 25));
  late.send({ type: 'failed', started: true, message: 'Camera stream ended.' });
  await second.advanceBy(500);
  expect(second.onError).toHaveBeenCalledWith('Camera stream ended.');
  expect(second.onFrameBuffer).not.toHaveBeenCalled();
  second.stop();
});
