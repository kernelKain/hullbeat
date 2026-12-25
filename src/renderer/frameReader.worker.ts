import { FrameReader, type FrameReaderCommand } from './frameReader';

let reader: FrameReader | undefined;

self.onmessage = ({ data }: MessageEvent<FrameReaderCommand>) => {
  if (data.type === 'preset') reader?.setPreset(data.preset);
  else {
    reader = new FrameReader(data, (event) => self.postMessage(event));
    void reader.run();
  }
};
