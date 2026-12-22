import { SmartSpectraLogLevel, SmartSpectraSDK, type SmartSpectraLogLevelValue } from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { SensorBridge, resolveSmartSpectraApiKey } from '../src/main/sensorBridge';
import type { BiometricFrame, SensorErrorEvent } from '../src/shared/contracts';

function parseArgs(): { durationSec: number; checkOnly: boolean; verbose: boolean; metricProfile: 'full' | 'pulse_acoustic' } {
  const args = process.argv.slice(2);
  let durationSec = 25;
  let checkOnly = false;
  let verbose = false;
  let metricProfile: 'full' | 'pulse_acoustic' = 'full';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--check-only') {
      checkOnly = true;
    } else if (args[i] === '--verbose') {
      verbose = true;
    } else if (args[i] === '--mode' && args[i + 1]) {
      metricProfile = args[i + 1] === 'pulse-acoustic' ? 'pulse_acoustic' : 'full';
      i += 1;
    } else if (args[i] === '--duration' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed)) {
        durationSec = Math.max(5, Math.min(45, Math.round(parsed)));
      }
      i += 1;
    }
  }
  return { durationSec, checkOnly, verbose, metricProfile };
}

async function main(): Promise<void> {
  const { durationSec, checkOnly, verbose, metricProfile } = parseArgs();
  const cameras = SmartSpectraSDK.availableCameras();
  const hasKey = Boolean(resolveSmartSpectraApiKey());

  console.log('=== HULLBEAT EP-01 PROBE ===');
  console.log(`SDK Version: ${SmartSpectraSDK.version}`);
  console.log(`enableTelemetry: false (enforced)`);
  console.log(`SMARTSPECTRA_API_KEY: ${hasKey ? 'PRESENT (redacted)' : 'MISSING'}`);
  console.log(`Discovered Cameras (${cameras.length}):`, cameras.map((c) => c.name || c.id));

  if (checkOnly) {
    console.log('Check-only mode complete (no camera opened, 0 billed calls).');
    process.exit(hasKey && cameras.length > 0 ? 0 : 1);
  }

  if (!hasKey) {
    console.error('EP-01 ABORTED: SMARTSPECTRA_API_KEY is missing.');
    process.exit(1);
  }

  let frameCount = 0;
  let talkingCount = 0;
  let blinkingCount = 0;
  let firstPulseSec: number | null = null;
  let firstBreathSec: number | null = null;
  let lastFrame: BiometricFrame | null = null;
  let minEar = Number.POSITIVE_INFINITY;
  let maxEar = Number.NEGATIVE_INFINITY;
  const validationHints = new Set<string>();
  let lastOpticalKey = '';
  const errors: SensorErrorEvent[] = [];
  const rawCounts = {
    pulseRate: 0,
    arterialPressureTrace: 0,
    breathRate: 0,
    breathUpperTrace: 0,
    talking: 0,
    blinking: 0,
    landmarks: 0,
    maxLandmarkPts: 0,
  };
  const startedMs = performance.now();

  const logLevel: SmartSpectraLogLevelValue = verbose
    ? SmartSpectraLogLevel.kInfo
    : SmartSpectraLogLevel.kWarning;

  const bridge = new SensorBridge({
    captureMode: 'sdk_camera',
    metricProfile,
    sdkFactory: (opts) => new SmartSpectraSDK({ ...opts, logLevel }),
    metricsDecoder: (buf) => {
      const m = decodeMetrics(buf);
      rawCounts.pulseRate += m.cardio?.pulseRate?.length ?? 0;
      rawCounts.arterialPressureTrace += m.cardio?.arterialPressureTrace?.length ?? 0;
      rawCounts.breathRate += m.breathing?.rate?.length ?? 0;
      rawCounts.breathUpperTrace += m.breathing?.upperTrace?.length ?? 0;
      rawCounts.talking += m.face?.talking?.length ?? 0;
      rawCounts.blinking += m.face?.blinking?.length ?? 0;
      const lm = m.face?.landmarks ?? [];
      rawCounts.landmarks += lm.length;
      for (const item of lm) {
        const len = item.value?.length ?? 0;
        if (len > rawCounts.maxLandmarkPts) rawCounts.maxLandmarkPts = len;
      }
      return m;
    },
    onStatus: (status) =>
      console.log(`[STATUS] processingStatus=${status} at ${((performance.now() - startedMs) / 1000).toFixed(1)}s`),
    onFrame: (frame) => {
      frameCount += 1;
      lastFrame = frame;
      const elapsedSec = (performance.now() - startedMs) / 1000;
      if (frame.pulseBpm !== null && firstPulseSec === null) {
        firstPulseSec = elapsedSec;
      }
      if (frame.breathBpm !== null && firstBreathSec === null) {
        firstBreathSec = elapsedSec;
      }
      if (frame.isTalking) talkingCount += 1;
      if (frame.isBlinking) blinkingCount += 1;
      if (frame.earScore !== null) {
        minEar = Math.min(minEar, frame.earScore);
        maxEar = Math.max(maxEar, frame.earScore);
      }
      const optKey = `${frame.opticalCode}:${frame.opticalHint}`;
      if (optKey !== lastOpticalKey) {
        lastOpticalKey = optKey;
        console.log(`[OPTICAL @ ${elapsedSec.toFixed(1)}s] code=${frame.opticalCode} hint=${frame.opticalHint || 'OK'}`);
      }
      if (frame.opticalHint) {
        validationHints.add(optKey);
      }
    },
    onError: (err) => {
      errors.push(err);
      console.error(
        `[SENSOR_ERROR @ ${((performance.now() - startedMs) / 1000).toFixed(1)}s] ${err.code}: ${err.message}`,
      );
    },
  });

  const startRes = await bridge.startSession({
    cameraConsentGranted: true,
    enableTelemetry: false,
    consentedAtIso: new Date().toISOString(),
  });

  if (!startRes.ok) {
    console.error(`EP-01 START FAILED: ${startRes.code} — ${startRes.message}`);
    process.exit(1);
  }

  console.log(
    `Session started (${startRes.data.captureMode}, enableTelemetry=${startRes.data.enableTelemetry}). Running bounded live probe for ${durationSec}s...`,
  );

  await new Promise((resolve) => setTimeout(resolve, durationSec * 1000));
  await bridge.stopSession();

  const elapsedSec = (performance.now() - startedMs) / 1000;
  const hz = frameCount / Math.max(0.1, elapsedSec);

  console.log('=== EP-01 SUMMARY (REDACTED) ===');
  console.log(`Elapsed: ${elapsedSec.toFixed(1)}s | Frames: ${frameCount} | Effective Rate: ${hz.toFixed(1)} Hz`);
  console.log('Raw decoded counts:', JSON.stringify(rawCounts));
  console.log(
    `Pulse: ${lastFrame?.pulseBpm ?? 'null'} BPM (conf=${lastFrame?.pulseConf ?? 0}, stable=${lastFrame?.pulseStable ?? false}, firstAt=${firstPulseSec?.toFixed(1) ?? 'none'}s, ppgSamples=${lastFrame?.ppgTrace.length ?? 0})`,
  );
  console.log(
    `Breath: ${lastFrame?.breathBpm ?? 'null'} BPM (conf=${lastFrame?.breathConf ?? 0}, stable=${lastFrame?.breathStable ?? false}, firstAt=${firstBreathSec?.toFixed(1) ?? 'none'}s, traceSamples=${lastFrame?.breathTrace.length ?? 0})`,
  );
  console.log(
    `Face: talkingFrames=${talkingCount}, blinkingFrames=${blinkingCount}, earRange=${Number.isFinite(minEar) ? `${minEar.toFixed(3)}..${maxEar.toFixed(3)}` : 'none'}`,
  );
  console.log(`Validation hints seen: ${validationHints.size > 0 ? [...validationHints].join(' | ') : 'none'}`);
  console.log(`Errors: ${errors.length}`);
  console.log('Teardown: stopSession() completed cleanly (V4L2 camera released).');

  const ok = errors.length === 0 && frameCount > 0;
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('EP-01 fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
