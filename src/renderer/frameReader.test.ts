import { expect, it, vi } from 'vitest';
import { FrameReader, type FrameReaderEvent } from './frameReader';

function setup(copyTo = async (dest: Uint8ClampedArray) => { dest.fill(120); }) {
  let feed!: ReadableStreamDefaultController<VideoFrame>;
  const close = vi.fn();
  const events: FrameReaderEvent[] = [];
  const sink = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
  const frames = new ReadableStream<VideoFrame>({ start: (controller) => { feed = controller; } });
  void new FrameReader({ frames, sink: sink as unknown as MessagePort, preset: 'auto' }, (event) => events.push(event)).run();
  return {
    close, events, sink,
    end: () => feed.close(),
    send: (timestamp: number) => feed.enqueue({ timestamp, visibleRect: { width: 4, height: 4 }, copyTo, close } as unknown as VideoFrame),
  };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

it('sends each frame once with its capture spacing and reports a slow camera honestly', async () => {
  const { close, events, send, sink } = setup();
  for (let i = 0; i < 21; i += 1) {
    send(i * 50_000);
    await settle();
    sink.onmessage({ data: { ok: true } });
  }
  await settle();
  const stamps = sink.postMessage.mock.calls.map(([frame]) => frame.tsUs as number);
  expect(stamps).toHaveLength(21);
  expect(stamps.slice(1).every((ts, i) => ts - stamps[i]! === 50_000)).toBe(true);
  expect(sink.postMessage.mock.calls[0]![0].rgba.byteLength).toBe(64);
  expect(events).toContainEqual({ type: 'rate', medianGapUs: 50_000 });
  expect(events[0]).toMatchObject({ type: 'report', stats: { luma: 120 } });
  expect(close).toHaveBeenCalledTimes(21);
});

it('waits when the desktop process falls behind and passes rejections on', async () => {
  const { events, send, sink } = setup();
  for (let i = 0; i < 6; i += 1) send(i * 33_333);
  await settle();
  expect(sink.postMessage).toHaveBeenCalledTimes(4);
  sink.onmessage({ data: { ok: false, code: 'SDK_RUNTIME_ERROR', message: 'stopped' } });
  await settle();
  expect(sink.postMessage).toHaveBeenCalledTimes(5);
  expect(events).toContainEqual({ type: 'rejected', code: 'SDK_RUNTIME_ERROR', message: 'stopped' });
});

it('says whether capture had started when it fails', async () => {
  const unsupported = setup(async () => { throw new Error('unsupported'); });
  unsupported.send(0);
  await settle();
  expect(unsupported.events).toEqual([{ type: 'failed', started: false, message: 'unsupported' }]);
  expect(unsupported.close).toHaveBeenCalledOnce();

  const unplugged = setup();
  unplugged.send(0);
  await settle();
  unplugged.end();
  await settle();
  expect(unplugged.events.at(-1)).toEqual({ type: 'failed', started: true, message: 'Camera stream ended.' });
});

it("posts frames without a transfer list so Electron MessagePortMain preserves payload fields", async () => {
  const { send, sink } = setup();
  send(0);
  await settle();
  expect(sink.postMessage).toHaveBeenCalledTimes(1);
  expect(sink.postMessage.mock.calls[0]).toHaveLength(1);
});
