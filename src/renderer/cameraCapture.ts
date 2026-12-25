import { tuneCameraTrack, type CameraLightStats, type CameraPreset } from './cameraOptimizer';
import type { FrameReaderCommand, FrameReaderEvent } from './frameReader';
import { FrameTuner, type FrameReport } from './frameTuner';

type FrameProcessor = new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: ReadableStream<VideoFrame> };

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
  /** Hands a port to the desktop app so frames skip the render thread. Without it, onFrameBuffer is used. */
  connectFramePort?: (port: MessagePort) => void;
  onFrameRejected?: (code: string, message: string) => void;
  /** Asks the desktop app to stop the named webcam lowering its frame rate in dim light. */
  holdFrameRate?: (cameraLabel: string) => Promise<boolean>;
  onError: (msg: string) => void;
}

export interface CameraPumpHandle {
  stream: MediaStream;
  /** Resolves false when the camera cannot sustain SmartSpectra's 25 FPS minimum. */
  ready: Promise<boolean>;
  setPreset: (preset: CameraPreset) => void;
  stop: () => void;
}

const FRAME_BUFFER_SIZE = 8;
const MAX_MEDIAN_GAP_US = 39_000;
const SETTLE_WINDOWS = 4;
const READY_TIMEOUT_MS = 10_000;

export async function startCameraPump(options: CameraPumpOptions): Promise<CameraPumpHandle> {
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const targetFps = options.targetFps ?? 30;
  const { signal, videoEl } = options;
  signal?.throwIfAborted();

  const requestStream = (strictFps: boolean) => navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: width },
      height: { ideal: height },
      frameRate: strictFps
        ? { ideal: targetFps, min: Math.min(25, targetFps), max: targetFps }
        : { ideal: targetFps },
    },
    audio: false,
  });
  let stream: MediaStream;
  try {
    stream = await requestStream(true);
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'OverconstrainedError') {
      stream = await requestStream(false);
    } else {
      throw error;
    }
  }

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
  let pendingPush = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lowLight: boolean | undefined;
  const frameIntervalMs = 1000 / targetFps;
  let preset = options.preset ?? 'auto';
  const track = stream.getVideoTracks()[0];
  let exposureRequested = false;
  let tuner: FrameTuner | undefined;
  const epochOffsetUs = Date.now() * 1000 - Math.round(performance.now() * 1000);
  let lastTsUs = 0;

  let rateHold: 'idle' | 'requesting' | 'held' | 'unsupported' = 'idle';
  let slowWindows = 0;
  let settleReady: (ok: boolean) => void = () => {};
  const ready = new Promise<boolean>((resolve) => { settleReady = resolve; });
  const readyDeadline = setTimeout(() => settleReady(false), READY_TIMEOUT_MS);

  const watchFrameRate = (medianGapUs: number) => {
    if (medianGapUs <= MAX_MEDIAN_GAP_US) {
      slowWindows = 0;
      settleReady(true);
    } else if (rateHold === 'idle') {
      rateHold = 'requesting';
      void (options.holdFrameRate?.(track?.label ?? '') ?? Promise.resolve(false)).catch(() => false).then((held) => {
        rateHold = held ? 'held' : 'unsupported';
        if (!held) settleReady(false);
      });
    } else if (rateHold === 'held') {
      slowWindows += 1;
      if (slowWindows >= SETTLE_WINDOWS) settleReady(false);
    }
  };

  const handleReport = ({ stats, dim }: FrameReport) => {
    const needsExposure = dim || stats.backlit || preset === 'lowlight';
    if (track && (lowLight === undefined || (needsExposure && !exposureRequested))) {
      void tuneCameraTrack(track, preset, needsExposure);
      exposureRequested = needsExposure;
    }
    if (dim !== lowLight) {
      lowLight = dim;
      options.onLowLightChange(dim);
    }
    options.onLightStats?.(stats);
  };

  const tick = () => {
    if (stopped || videoEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (inFlight) {
      pendingPush = true;
      return;
    }
    const vw = videoEl.videoWidth || width;
    const vh = videoEl.videoHeight || height;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }
    ctx.drawImage(videoEl, 0, 0, vw, vh);
    const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, vw, vh).data);
    inFlight = true;
    tuner ??= new FrameTuner(preset);
    const report = tuner.process(rgba, vw, vh, performance.now());
    if (report) handleReport(report);
    lastTsUs = Math.max(epochOffsetUs + Math.round(performance.now() * 1000), lastTsUs + 1);
    void options.onFrameBuffer(rgba.buffer, vw, vh, lastTsUs).catch((err) => {
      if (!stopped) options.onError(err instanceof Error ? err.message : 'Frame push failed.');
    }).finally(() => {
      inFlight = false;
      if (pendingPush && !stopped) {
        pendingPush = false;
        tick();
      }
    });
  };

  let nextTickMs = performance.now() + frameIntervalMs;
  const scheduleNext = () => {
    if (stopped) return;
    const now = performance.now();
    if (nextTickMs < now - frameIntervalMs) nextTickMs = now;
    const delay = Math.max(1, Math.round(nextTickMs - now));
    timer = setTimeout(() => {
      if (stopped) return;
      nextTickMs += frameIntervalMs;
      tick();
      scheduleNext();
    }, delay);
  };

  const startCanvasCapture = () => {
    nextTickMs = performance.now() + frameIntervalMs;
    settleReady(true);
    scheduleNext();
  };

  // Capture runs in a worker so heavy 3D frames cannot delay it below SmartSpectra's 25 FPS minimum.
  const Processor = (globalThis as { MediaStreamTrackProcessor?: FrameProcessor }).MediaStreamTrackProcessor;
  let worker: Worker | undefined;
  const command = (message: FrameReaderCommand, transfer: Transferable[] = []) => worker?.postMessage(message, transfer);
  if (Processor && track && options.connectFramePort) {
    const { port1, port2 } = new MessageChannel();
    const fail = (message: string, started: boolean) => {
      if (stopped || !worker) return;
      worker.terminate();
      worker = undefined;
      if (started) options.onError(message);
      else startCanvasCapture();
    };
    worker = new Worker(new URL('./frameReader.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = () => fail('Camera worker failed.', false);
    worker.onmessage = ({ data }: MessageEvent<FrameReaderEvent>) => {
      if (stopped) return;
      if (data.type === 'report') handleReport(data);
      else if (data.type === 'rate') watchFrameRate(data.medianGapUs);
      else if (data.type === 'rejected') options.onFrameRejected?.(data.code, data.message);
      else fail(data.message, data.started);
    };
    options.connectFramePort(port2);
    const frames = new Processor({ track, maxBufferSize: FRAME_BUFFER_SIZE }).readable;
    command({ type: 'start', frames, sink: port1, preset }, [frames, port1]);
  } else startCanvasCapture();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    if (timer !== undefined) clearTimeout(timer);
    worker?.terminate();
    clearTimeout(readyDeadline);
    settleReady(false);
    release();
  };
  signal?.addEventListener('abort', stop, { once: true });

  return {
    stream,
    ready,
    setPreset: (next: CameraPreset) => {
      preset = next;
      tuner?.setPreset(next);
      command({ type: 'preset', preset: next });
      if (track) void tuneCameraTrack(track, preset, lowLight || preset === 'lowlight');
    },
    stop,
  };
}
