/// <reference types="vite/client" />
import type { HubApi } from '../preload/connections';
import type { MidgardApi } from '../preload/main';

declare global {
  interface Window {
    midgard: MidgardApi;
    midgardHub: HubApi;
  }
}

export {};
