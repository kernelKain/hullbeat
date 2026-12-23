interface CameraSignalReadoutProps {
  pushFps?: number;
  pulseConf: number | null;
}

export function CameraSignalReadout({ pushFps, pulseConf }: CameraSignalReadoutProps) {
  return <dl className="hb-camera-signal" aria-label="Camera signal">
    <div><dt>CAM FPS</dt><dd>{pushFps ?? '—'}</dd></div>
    <div><dt>PULSE CONF</dt><dd>{pulseConf === null ? '—' : `${Math.round(pulseConf)}%`}</dd></div>
  </dl>;
}
