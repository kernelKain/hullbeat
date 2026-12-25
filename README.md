# Hullbeat

**Your body is the controller.** A native Electron + Three.js abyssal submarine stealth thriller powered by live **Presage SmartSpectra** webcam biometrics — with zero wearables and zero microphone access.

Pilot the `HB-02 Valkyrie` across three deep-sea canyons while an acoustic-hunting Anglerfish Leviathan stalks you by sound and depth. Your live heart rate, chest breathing, visual speech, and eye closure materially control stealth, Bio-Lock security irises, sonar echoes, and **"Don't Look"** viewport encounters.

---

## Quick Start (Clone & Run)

**Prerequisites:** Node.js `>= 22`, npm, a standard webcam for live play (Linux x64 / Electron desktop).

```bash
git clone https://github.com/kernelKain/hullbeat.git
cd hullbeat
npm install
cp .env.example .env
# Edit .env locally and set SMARTSPECTRA_API_KEY=<your-key>
# (Register a key at https://physiology.presagetech.com/auth/register)
npm run dev
```

To build and launch the production desktop bundle:

```bash
npm run build
npm start
```

### Offline Fixture Mode (No Webcam or API Key Needed)

On the Pre-Dive Manifest screen, click **Browse Offline Missions** and choose **Offline Fixture**. The game uses synthetic biometrics and never opens the camera. Fixture and Assist runs are **UNRANKED** and cannot replace saved campaign grades.

### First Live Dive: Prove the Controls

Choose **The Sunlit Shelf / Tryhard** with Assist off. During equalization, look straight ahead with eyes open. When prompted, close both eyes for one second, then reopen. Look for **Eye control calibrated**. If skipped, Hullbeat estimates a threshold from open eyes. Fast Launch reuses the thresholds in memory.

Press `P` in a live dive to see eye tracking and the last hold of at least 0.3 s. `LOST` means the camera isn't supplying fresh eye measurements; face an even light and keep both eyes in frame. Press `B` for biometrics. Each iris starts listening within 115 m. Stop, watch the highlighted step, and then steer through the center when the iris opens.

1. **900 m: Voice → Pulse.** Steering alone won't open it. Mouth words for 0.5 s, then let your pulse settle within 12 BPM above your own baseline for 2.5 s.
2. **1,970 m: Eyes → Breath.** Close both eyes for 0.7 s, reopen them, then breathe comfortably and steadily for 3 s. The game checks the chest trace and a breathing rate of 16/min or lower. No breath hold is required.
3. **3,210 m: Voice → Pulse.** Repeat under pressure. An alarm restarts the sequence. Leaving range breaks the current hold but preserves completed steps.

The game switches missing vital steps to camera gestures after 2 s. An unavailable signal is not the same as a high reading. If a target feels uncomfortable, stop or use an offline fixture. For a demo, show the live readout and the gate together; synthetic runs do not demonstrate camera tracking.

**After the dive**, check Solved iris steps in the debrief. It counts each completed gate's actual sequence, including replacements for unavailable vitals. It excludes rams, partial attempts and failed sequences. A zero means the channel did not solve a gate, even if it affected stealth. Fixture and unranked counts are labeled separately.

---

## How Your Body Controls the Submarine

Hullbeat uses `@smartspectra/node-sdk` (camera-only, no microphone) for four live biometric channels:

| SmartSpectra Signal | Gameplay Effect |
|---|---|
| **Pulse (`BPM` / `ΔBPM` + PPG trace)** | Raises/shrinks your glowing acoustic ring above your calibrated resting baseline, drives adaptive music tempo (`60–140 BPM`), unlocks `CALM PULSE` Bio-Lock steps, and awards calm O₂ regen when confidence `>= 40%`. |
| **Chest Breathing (`RPM` + trace)** | Steady breathing engages **Silent Ballast** and solves `STEADY BREATH` steps. A brief flat trace after motion can also engage **Dead Silent**, dimming lights at extra O₂ cost. |
| **Eye Closure (`EAR` from 478 landmarks + blinking)** | Closing both eyes for `0.5 s` fires a **Deep Echo** wireframe sonar pulse through blackout zones, unlocks `SHUT EYES` Bio-Lock steps, and survives **"Don't Look"** encounters when the Leviathan's eye sweeps across your forward glass. |
| **Visual Speech (`talking` mouth movement)** | Silent lip movement (no microphone) unlocks `SPEAK / WHISPER` Bio-Lock steps and opens **Voice Resonance Caches** (`+1 Torpedo`, `+1 Flare`). |

### Signal-Only Bio-Locks

Each route has three to five **Bio-Lock Irises** requiring ordered signals (`EYES` 0.7 s, `VOICE` 0.5 s, `BREATH` 3.0 s, `PULSE` 2.5 s).
- In standard live play, keyboard shortcuts **cannot** bypass Bio-Locks (`F` is disabled; `Space` fires a noisy `160 m` acoustic ping that never counts as an eye signal).
- If pulse or breath degrades for `2 s`, the lock automatically swaps that step to `EYES` or `VOICE` so you are never soft-locked by lighting drift.
- Failing a Bio-Lock emits a `180 m` noise burst. Ramming costs one hull plate and is available only on **Casual with Assist or Offline Fixture**.
- **Assist Mode** (toggleable on Mission Select or in Settings) restores keyboard substitutes (`F` voice, `Space` eyes) for accessibility and marks the run **`ASSISTED · UNRANKED`**.

### "Don't Look" Encounters & Optional Flinch Tracking

- Above **Casual**, the Leviathan can press its colossal bioluminescent eye across the forward glass (`WARN` `2.5 s` → `PASS` `3–6 s` by difficulty). Keep your eyes shut (`> 180 ms` open triggers a `STRIKE`: `-1` hull plate + immediate `HUNT`). Face loss pauses the timer for up to `1 s`.
- **Flashing-Image Warning:** Dives include floodlight flickers and ambush cues. Toggle **Reduced Motion** in Settings (or OS preferences) to disable flashes and camera shake while keeping full gameplay mechanics.
- **Flinch Tracking (`FLINCH_ENABLED = false`):** Optional facial-expression (`FEAR` / `SURPRISE` + pulse jump) flinch counting is built and unit-tested behind `FLINCH_ENABLED = false` until verified on live camera hardware.

---

## Controls

| Input | Action |
|---|---|
| `W / S`, `A / D` or left/right arrows | Thrust forward/back, steer left/right |
| `R / C` or up/down arrows | Ascend / Dive (3D canyon altitude) |
| `Shift` | Emergency Boost (louder acoustic ring) |
| `E` or left click in viewport | Launch Acoustic Decoy Torpedo |
| `Q` | Deploy Thermal Countermeasure Flare |
| `Space` | Active Sonar Ping (`160 m` noise in ranked play); in Assist/Fixture tap for eye gates or hold throughout Don't Look |
| `F` | Assist/Fixture voice substitute only (no-op in live ranked play) |
| `V` | Toggle 3rd-Person Chase / Cockpit camera |
| `P` | Toggle Live Camera PIP preview |
| `M` | Mute / Unmute audio |
| `B / Tab / H` | Biometric scopes / telemetry drawer / field manual |
| `Esc` | Pause dive |

---

## Five Difficulty Modes (All 3 Levels Open From Launch)

All three routes (**Level 1: The Sunlit Shelf**, **Level 2: The Sunken Graveyard**, **Level 3: The Hadal Caldera**) are unlocked immediately. Best grades are saved per route and difficulty.

| Difficulty | Hull | Retries | Signals / Gate | Don't Look | Notes |
|---|---:|---:|---:|---:|---|
| **Casual** | 4 | 2 | 1 | 0 | One camera gesture per ranked iris |
| **Tryhard** *(default)* | 3 | 1 | 2 | 1 (`3 s`) | Gesture plus vital |
| **No Mercy** | 2 | 1 | 2 | 1 (`4 s`) | Faster Leviathan, shorter windows |
| **Skill Issue** | 2 | 0 | 3 | 2 (`5 s`) | Tighter windows, stronger scares |
| **Touch Grass** | 1 | 0 | 4 | 3 (`6 s`) | All four channels per iris when available |

---

## Audio & Optional Studio Layer

Hullbeat ships with a self-contained Web Audio master mix (`music`, `sfx`, and `voice` buses → compressor → brickwall limiter `<= -1 dBFS`), 3.5 s procedural cavern reverb, pink-noise water bed, hull creaks, bubbles, HRTF 3D Leviathan spatialization, per-level harmonic scales (`D Dorian`, `C Phrygian`, `E Locrian`) synced to your live heart rate (`60–140 BPM`), menu/calibration/debrief music, and a `700 ms` pre-lunge silence scare. Zero external files or API keys are required.

An optional offline ElevenLabs studio layer is prepared in `src/shared/audioManifest.json` and `scripts/generate-elevenlabs-audio.mjs` (`POST /v1/music` with `force_instrumental: true` + SFX + radio lines):

```bash
node scripts/generate-elevenlabs-audio.mjs --dry-run
```

The dry run prints exact job counts and estimated credits with `$0` spent, zero network calls, and zero files written. Every file in `public/audio/` is optional; missing or broken files fall back automatically to the built-in procedural mix. Hullbeat never reads `ELEVENLABS_API_KEY` or calls ElevenLabs at runtime.

---

## Privacy, Telemetry & Security

- **Non-medical interactive game only.** Hullbeat does not diagnose, treat, or evaluate any health condition.
- **Explicit pre-dive camera consent** before any camera stream opens; zero microphone access (`audio: false`).
- **RAM-only video processing:** Raw camera frames are never written to disk or uploaded.
- **SmartSpectra telemetry is OFF by default** (`enableTelemetry: false`) unless you explicitly opt in on the Pre-Dive Manifest.
- **Local-only dive exports** (`PNG` strip chart + `JSON` telemetry summary) with one-click **Delete All Local Logs**.
- **Clean camera release:** Closing the window mid-dive stops the webcam tracks and SmartSpectra session immediately.

### Linux Electron Sandbox Note

On Linux systems where AppArmor restricts unprivileged user namespaces and Electron's `chrome-sandbox` binary is not root-owned SUID, `npm start` / `npm run dev` prints a clear notice and launches with `--no-sandbox`. To enable Electron's native sandbox on Linux, run once:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

---

## Verification & Development Scripts

```bash
npm run typecheck         # Strict TypeScript check (renderer + main + preload)
npm test                  # Unit & integration test suite (Vitest)
npm run test:eval         # Scripted pilot evaluation across difficulties & signal modes
npm run test:desktop      # Build and smoke-test Electron with synthetic video and a stand-in SDK
npm run check:compliance  # Scans for secrets, prohibited claims, telemetry defaults
npm run build             # Production main + code-split renderer build (lazy 3D)
```

The desktop test requires a graphical session. It runs the production renderer and preload in a temporary Electron profile, checks consent and telemetry defaults, pumps synthetic camera frames, enters a dive, stops capture and verifies both exports. It does not open a physical webcam, authenticate with Presage, or measure real signal accuracy.

---

## Known Limits

- Live pulse & chest breathing accuracy depends on front-facing light, sitting reasonably still, and a camera sustaining `>= 25 FPS`. If pulse or breath degrades, Hullbeat expires stale values, surfaces SmartSpectra optical hints, and falls back to `EYES`/`VOICE` on Bio-Locks instead of freezing old readings.
- See Presage's [Model Cards and Limitations](https://github.com/Presage-Security/SmartSpectra/blob/main/docs/model-cards-and-limitations.md) for SDK operating envelopes.

## Credits & License

- Built with [Presage SmartSpectra Node/Electron SDK](https://smartspectra.presagetech.com/docs/nodejs), Electron, React, TypeScript, Vite, and Three.js.
- Licensed under the **MIT License**.
