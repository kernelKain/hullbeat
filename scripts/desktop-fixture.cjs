const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app } = require('electron');
const bridge = require('../dist/electron/main/sensorBridge');

// Isolate both capture and SDK before loading the production main process.
assert(app.commandLine.hasSwitch('use-fake-device-for-media-stream'));
assert(path.basename(app.getPath('userData')).startsWith('hullbeat-desktop-test-'));
let frames = 0;
let stopped = false;
let started = false;
let clock = 0;
let holdEyes = false;
function landmarks(ear) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  for (const [left, right, top1, top2, bottom1, bottom2] of [
    [33, 133, 160, 158, 144, 153], [362, 263, 385, 387, 380, 373],
  ]) {
    points[left].x = 0.4;
    points[right].x = 0.6;
    points[top1].y = points[top2].y = 0.5 - ear * 0.1;
    points[bottom1].y = points[bottom2].y = 0.5 + ear * 0.1;
  }
  return points;
}
class FixtureSDK extends EventEmitter {
  useCustomInput() {}
  start() { started = true; }
  sendFrame() {
    frames++;
    // Advance the calibration clock without waiting 30 real seconds.
    clock += frames <= 60 ? 40 : clock < 31000 ? 1000 : 33;
    this.emit('metrics', Buffer.alloc(0));
    return true;
  }
  async stopAsync() { stopped = true; }
  async destroy() {}
}

bridge.SensorBridge = class extends bridge.SensorBridge {
  constructor(options) {
    super({
      ...options, nowMs: () => clock, apiKeyResolver: () => 'fixture',
      sdkFactory: config => {
        assert.equal(config.enableTelemetry, false);
        return new FixtureSDK();
      },
      metricsDecoder: () => ({
        cardio: { pulseRate: [{ value: 70, confidence: 92, stable: true }] },
        breathing: { rate: [{ value: 14, confidence: 90, stable: true }], upperTrace: [{ value: Math.sin(frames / 10) }] },
        face: {
          talking: [{ detected: false }], blinking: [{ detected: false }],
          landmarks: [{ value: landmarks(holdEyes || (frames >= 36 && frames <= 54) ? 0.217 : 0.28) }],
        },
      }),
    });
  }
};

async function run(win) {
  const js = expression => win.webContents.executeJavaScript(expression);
  const visible = async selector => {
    for (let i = 0; i < 120; i++) {
      if (await js(`Boolean(document.querySelector('${selector}'))`)) return;
      await wait(100);
    }
    throw Error(`missing ${selector}`);
  };
  const click = async selector => {
    await visible(selector);
    await js(`document.querySelector('${selector}').click()`);
  };
  await visible('.manifest-begin');
  assert(await js(`document.querySelector('.manifest-begin').disabled && !!window.hullbeat`));
  await click('[name=cameraConsentGranted]');
  await click('.manifest-begin');
  await visible('.mission-live');
  assert(!started);
  await click('.mission-live');
  await visible('.equalization-shell');
  await visible('.equalization-guide-label[data-ready="true"]');
  await visible('.hb-comms-dock');
  assert(started && frames >= 31);
  await click('[aria-label="Camera PIP"]');
  await visible('.hb-live-pip');
  const waitForEye = async state => {
    for (let i = 0; i < 50; i++) {
      if (await js(`document.querySelector('.hb-live-pip').innerText.includes('${state}')`)) return;
      await wait(100);
    }
    throw Error(`PIP did not show ${state}`);
  };
  await waitForEye('OPEN');
  holdEyes = true;
  await waitForEye('CLOSED');
  const startFrame = frames;
  while (frames - startFrame < 22) await wait(50);
  holdEyes = false;
  await waitForEye('OPEN');
  await waitForEye('LAST HOLD');
  await click('[aria-label="Settings"]');
  await js(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Finish & Debrief')).click()`);
  await visible('.debrief-export');
  assert(stopped);
  assert(await js(`[...document.querySelectorAll('video')].every(v=>!v.srcObject)`));
  await click('.debrief-export');
  const dir = path.join(app.getPath('userData'), 'dives');
  for (let i = 0; i < 50; i++) {
    const files = await readdir(dir).catch(() => []);
    const json = files.find(f => f.endsWith('.json'));
    const png = files.find(f => f.endsWith('.png'));
    if (json && png) {
      const log = JSON.parse(await readFile(path.join(dir, json), 'utf8'));
      assert.equal(log.outcome, 'ABORTED');
      assert.equal(log.unranked, false);
      assert.equal(log.composure.deepEchoPings, 1);
      assert.equal((await readFile(path.join(dir, png))).subarray(1, 4).toString(), 'PNG');
      return;
    }
    await wait(100);
  }
  throw Error('missing PNG/JSON export');
}

app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', () => {
    run(win).then(() => {
      console.log('DESKTOP_FIXTURE: PASS consent, synthetic camera, eye calibration, open/closed PIP, Deep Echo, shutdown, PNG + JSON');
      app.quit();
    }).catch(error => {
      console.log(`DESKTOP_FIXTURE: FAIL ${error.message.split('\n')[0]} after ${frames} frames`);
      app.exit(1);
    });
  });
});
require('../dist/electron/main/index');
