# hullbeat
2D CRT submarine stealth game powered by live pulse, breathing, speech, and eye-shutter signals via the Presage SmartSpectra SDK.

## Optional studio audio

The game ships with procedural effects and adaptive music. Without studio voice files, the dive computer uses radio tones and captions. Voice, sound effects, and music can be switched off independently.

Run `node scripts/generate-elevenlabs-audio.mjs --dry-run` to see the jobs and estimated credits without using a key, making a request, or writing files. Actual generation requires approval for paid usage and a locally configured `ELEVENLABS_API_KEY`. The game never reads that key or calls ElevenLabs at runtime. Rebuild to bundle generated files from `public/audio`.
