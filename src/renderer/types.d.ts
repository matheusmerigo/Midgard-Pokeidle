/// <reference types="vite/client" />
import type { HubApi } from '../preload/hubPreload';
import type { MidgardApi } from '../preload/preload';

declare global {
  interface Window {
    midgard: MidgardApi;
    midgardHub: HubApi;
  }
}

export {};
