import {
  analyzeFrameLighting,
  CameraOptimizer,
  tuneCameraTrack,
  type CameraLightStats,
  type CameraPreset,
} from './cameraOptimizer';

export interface CameraPumpOptions {
  videoEl: HTMLVideoElement;
  width?: number;
  height?: number;
  targetFps?: number;
  preset?: CameraPreset;
  signal?: AbortSignal;
  onFrameBuffer: (rgba: ArrayBuffer, width: number, height: number, tsUs: number) => Promise<void>;
  onLowLightChange: (lowLight: boolean) => void;
  onLightStats?: (stats: CameraLightStats) => void;
  onError: (msg: string) => void;
}

export interface CameraPumpHandle {
  stream: MediaStream;
  setPreset: (preset: CameraPreset) => void;
  stop: () => void;
}

const LIGHT_SAMPLE_INTERVAL_MS = 500;
const PUSH_FPS_WINDOW_MS = 1000;
const LOW_LIGHT_LUMA = 60;
const RECOVERED_LIGHT_LUMA = 72;

export async function startCameraPump(options: CameraPumpOptions): Promise<CameraPumpHandle> {
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const targetFps = options.targetFps ?? 30;
  const { signal, videoEl } = options;
  signal?.throwIfAborted();

  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: targetFps, min: Math.min(20, targetFps), max: targetFps },
    },
    audio: false,
  });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const track of stream.getTracks()) track.stop();
    if (videoEl.srcObject === stream) videoEl.srcObject = null;
  };
  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D;
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', release, { once: true });
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    await videoEl.play();
    signal?.throwIfAborted();
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Failed to create 2D capture canvas context.');
    ctx = context;
  } catch (error) {
    release();
    throw error;
  } finally {
    signal?.removeEventListener('abort', release);
  }

  let stopped = false;
  let inFlight = false;
  let videoFrameId: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastLightSampleMs = -Infinity;
  let firstPushMs: number | undefined;
  const pushTimes: number[] = [];
  let lowLight: boolean | undefined;
  let exposureRequested = false;
  const optimizer = new CameraOptimizer(options.preset ?? 'auto');
  const epochOffsetUs = Date.now() * 1000 - Math.round(performance.now() * 1000);
  let lastTsUs = 0;

  const tick = (nowMs: number) => {
    if (stopped) return;
    if (inFlight || videoEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const vw = videoEl.videoWidth || width;
    const vh = videoEl.videoHeight || height;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }

    ctx.drawImage(videoEl, 0, 0, vw, vh);
    const img = ctx.getImageData(0, 0, vw, vh);
    firstPushMs ??= nowMs;
    while ((pushTimes[0] ?? Infinity) <= nowMs - PUSH_FPS_WINDOW_MS) pushTimes.shift();
    pushTimes.push(nowMs);
    if (nowMs - lastLightSampleMs >= LIGHT_SAMPLE_INTERVAL_MS) {
      lastLightSampleMs = nowMs;
      const lighting = analyzeFrameLighting(img.data, vw, vh);
      const gain = optimizer.updateGain(lighting.faceLuma, nowMs, lighting);
      const dim = lighting.faceLuma < (lowLight ? RECOVERED_LIGHT_LUMA : LOW_LIGHT_LUMA);
      if (dim && !exposureRequested) {
        exposureRequested = true;
        const track = stream.getVideoTracks()[0];
        if (track) void tuneCameraTrack(track, optimizer.getPreset());
      }
      if (dim !== lowLight) {
        lowLight = dim;
        options.onLowLightChange(dim);
      }
      const preset = optimizer.getPreset();
      const elapsedMs = nowMs - firstPushMs;
      const pushFps = elapsedMs === 0 ? 0 : Math.round(elapsedMs < PUSH_FPS_WINDOW_MS
        ? (pushTimes.length - 1) * 1000 / elapsedMs : pushTimes.length);
      options.onLightStats?.({
        luma: Math.round(lighting.faceLuma),
        bgLuma: Math.round(lighting.bgLuma),
        backlit: lighting.backlit,
        gain, preset, pushFps,
        statusLabel: lighting.backlit
          ? preset === 'raw' ? 'BACKLIT · USE FRONT LIGHT' : 'BACKLIT · SHADOW LIFT ON'
          : dim ? 'LOW LIGHT · USE FRONT LIGHT' : 'CLEAR',
      });
    }

    const copy = img.data.buffer.slice(0);
    optimizer.applyInPlace(new Uint8ClampedArray(copy));

    const rawTsUs = epochOffsetUs + Math.round(performance.now() * 1000);
    const tsUs = rawTsUs > lastTsUs ? rawTsUs : lastTsUs + 1;
    lastTsUs = tsUs;

    inFlight = true;
    void options
      .onFrameBuffer(copy, vw, vh, tsUs)
      .catch((err) => {
        if (!stopped) {
          options.onError(err instanceof Error ? err.message : 'Frame push failed.');
        }
      })
      .finally(() => {
        inFlight = false;
      });
  };

  if (typeof videoEl.requestVideoFrameCallback === 'function') {
    const nextVideoFrame: VideoFrameRequestCallback = (nowMs) => {
      if (stopped) return;
      videoFrameId = videoEl.requestVideoFrameCallback(nextVideoFrame);
      tick(nowMs);
    };
    videoFrameId = videoEl.requestVideoFrameCallback(nextVideoFrame);
  } else {
    timer = setInterval(() => tick(performance.now()), Math.floor(1000 / targetFps));
  }

  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    if (videoFrameId !== undefined) videoEl.cancelVideoFrameCallback(videoFrameId);
    if (timer !== undefined) clearInterval(timer);
    release();
  };
  signal?.addEventListener('abort', stop, { once: true });

  return {
    stream,
    setPreset: (preset: CameraPreset) => {
      optimizer.setPreset(preset);
      const track = stream.getVideoTracks()[0];
      if (track) void tuneCameraTrack(track, preset);
    },
    stop,
  };
}
