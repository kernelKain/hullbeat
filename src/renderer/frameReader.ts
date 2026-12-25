import type { CameraPreset } from './cameraOptimizer';
import { FrameTuner, type FrameReport } from './frameTuner';

export interface FrameReaderInit {
  frames: ReadableStream<VideoFrame>;
  sink: MessagePort;
  preset: CameraPreset;
}

export type FrameReaderCommand = ({ type: 'start' } & FrameReaderInit) | { type: 'preset'; preset: CameraPreset };

export type FrameReaderEvent =
  | ({ type: 'report' } & FrameReport)
  | { type: 'rate'; medianGapUs: number }
  | { type: 'rejected'; code: string; message: string }
  | { type: 'failed'; message: string; started: boolean };

const RATE_WINDOW_FRAMES = 20;
const MAX_UNCONFIRMED_FRAMES = 4;

/** Reads camera frames and sends them to the desktop process, independent of the render thread. */
export class FrameReader {
  private readonly tuner: FrameTuner;
  private started = false;

  constructor(private readonly init: FrameReaderInit, private readonly emit: (event: FrameReaderEvent) => void) {
    this.tuner = new FrameTuner(init.preset);
  }

  setPreset(preset: CameraPreset): void {
    this.tuner.setPreset(preset);
  }

  async run(): Promise<void> {
    const { frames, sink } = this.init;
    const reader = frames.getReader();
    let unconfirmed = 0;
    let resume: (() => void) | undefined;
    sink.onmessage = ({ data }) => {
      unconfirmed -= 1;
      resume?.();
      if (!data.ok) this.emit({ type: 'rejected', code: data.code, message: data.message });
    };
    let offsetUs: number | undefined;
    let previousUs: number | undefined;
    let gaps: number[] = [];
    try {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done) throw new Error('Camera stream ended.');
        const { timestamp } = frame;
        const width = frame.visibleRect?.width ?? frame.codedWidth;
        const height = frame.visibleRect?.height ?? frame.codedHeight;
        const rgba = new Uint8ClampedArray(width * height * 4);
        try {
          await frame.copyTo(rgba, { format: 'RGBA' });
        } finally {
          frame.close();
        }
        if (previousUs !== undefined) gaps.push(timestamp - previousUs);
        previousUs = timestamp;
        if (gaps.length === RATE_WINDOW_FRAMES) {
          // The median ignores one-off stalls but catches a webcam slowing its shutter in dim light.
          this.emit({ type: 'rate', medianGapUs: gaps.sort((a, b) => a - b)[RATE_WINDOW_FRAMES / 2]! });
          gaps = [];
        }
        const report = this.tuner.process(rgba, width, height, performance.now());
        if (report) this.emit({ type: 'report', ...report });
        while (unconfirmed >= MAX_UNCONFIRMED_FRAMES) await new Promise<void>((resolve) => { resume = resolve; });
        offsetUs ??= Date.now() * 1000 - timestamp;
        unconfirmed += 1;
        this.started = true;
        // Electron MessagePortMain delivers null data when an ArrayBuffer transfer list is passed; use structured clone.
        sink.postMessage({ rgba: rgba.buffer, width, height, tsUs: Math.round(offsetUs + timestamp) });
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      this.emit({ type: 'failed', started: this.started, message: error instanceof Error ? error.message : 'Camera frame read failed.' });
    }
  }
}
