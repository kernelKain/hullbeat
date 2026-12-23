export interface CameraPumpOptions {
  videoEl: HTMLVideoElement;
  width?: number;
  height?: number;
  targetFps?: number;
  signal?: AbortSignal;
  onFrameBuffer: (rgba: ArrayBuffer, width: number, height: number, tsUs: number) => Promise<void>;
  onLowLightChange: (lowLight: boolean) => void;
  onError: (msg: string) => void;
}

export interface CameraPumpHandle {
  stream: MediaStream;
  stop: () => void;
}

const LIGHT_SAMPLE_INTERVAL_MS = 500;
const LOW_LIGHT_LUMA = 60;
const RECOVERED_LIGHT_LUMA = 72;

function sampleCenterLuma(rgba: Uint8ClampedArray, width: number, height: number): number {
  const gridSize = 8;
  let luma = 0;
  for (let row = 0; row < gridSize; row += 1) {
    const y = Math.floor((0.25 + (row + 0.5) / (2 * gridSize)) * height);
    for (let col = 0; col < gridSize; col += 1) {
      const x = Math.floor((0.25 + (col + 0.5) / (2 * gridSize)) * width);
      const i = (y * width + x) * 4;
      luma += 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    }
  }
  return luma / (gridSize * gridSize);
}

async function tryAutoExposure(track: MediaStreamTrack): Promise<void> {
  try {
    const caps = track.getCapabilities?.() as MediaTrackCapabilities & { exposureMode?: string[] };
    if (!caps?.exposureMode?.includes('continuous')) return;
    const settings = track.getSettings?.() as MediaTrackSettings & { exposureMode?: string };
    if (settings?.exposureMode === 'continuous') return;
    const auto: MediaTrackConstraintSet & { exposureMode: string } = { exposureMode: 'continuous' };
    await track.applyConstraints({ advanced: [auto] });
  } catch {
    // Some drivers advertise exposure controls but reject changes. Keep the preview lift.
  }
}

export async function startCameraPump(options: CameraPumpOptions): Promise<CameraPumpHandle> {
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const minIntervalMs = Math.floor(1000 / (options.targetFps ?? 30));
  const { signal, videoEl } = options;
  signal?.throwIfAborted();

  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: 30, min: 20 },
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
  let rafId = 0;
  let lastCaptureMs = 0;
  let lastLightSampleMs = -Infinity;
  let lowLight: boolean | undefined;
  let exposureRequested = false;
  const epochOffsetUs = Date.now() * 1000 - Math.round(performance.now() * 1000);
  let lastTsUs = 0;

  const tick = (nowMs: number) => {
    if (stopped) return;
    rafId = requestAnimationFrame(tick);

    if (inFlight || videoEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (nowMs - lastCaptureMs < minIntervalMs) return;

    const vw = videoEl.videoWidth || width;
    const vh = videoEl.videoHeight || height;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }

    ctx.drawImage(videoEl, 0, 0, vw, vh);
    const img = ctx.getImageData(0, 0, vw, vh);
    if (nowMs - lastLightSampleMs >= LIGHT_SAMPLE_INTERVAL_MS) {
      lastLightSampleMs = nowMs;
      const luma = sampleCenterLuma(img.data, vw, vh);
      const dim = luma < (lowLight ? RECOVERED_LIGHT_LUMA : LOW_LIGHT_LUMA);
      if (dim && !exposureRequested) {
        exposureRequested = true;
        const track = stream.getVideoTracks()[0];
        if (track) void tryAutoExposure(track);
      }
      if (dim !== lowLight) {
        lowLight = dim;
        options.onLowLightChange(dim);
      }
    }
    const copy = img.data.buffer.slice(0);

    const rawTsUs = epochOffsetUs + Math.round(performance.now() * 1000);
    const tsUs = rawTsUs > lastTsUs ? rawTsUs : lastTsUs + 1;
    lastTsUs = tsUs;
    lastCaptureMs = nowMs;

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

  rafId = requestAnimationFrame(tick);

  return {
    stream,
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      release();
    },
  };
}
