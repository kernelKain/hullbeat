import { existsSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import manifest from './src/shared/audioManifest.json' with { type: 'json' };

const bundledAudio = Object.entries(manifest).flatMap(([group, items]) => Object.keys(items)
  .map((id) => `${group}/${id}.mp3`)
  .filter((asset) => existsSync(new URL(`./public/audio/${asset}`, import.meta.url))));

export default defineConfig({
  plugins: [react()],
  base: './',
  define: { __HULLBEAT_AUDIO_PATHS__: JSON.stringify(bundledAudio) },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
});
