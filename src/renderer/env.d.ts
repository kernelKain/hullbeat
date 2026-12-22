/// <reference types="vite/client" />
import type { PreloadAPI } from '../shared/contracts';

declare global {
  interface Window {
    hullbeat?: PreloadAPI;
  }
}

export {};
