/// <reference types="vite/client" />
import type { MidgardApi } from '../preload/preload';

declare global {
  interface Window {
    midgard: MidgardApi;
  }
}

export {};
