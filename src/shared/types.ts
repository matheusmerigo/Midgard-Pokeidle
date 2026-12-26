import type { GridPreset } from './grid';

export type EcoMode = 'normal' | 'eco' | 'ultra';

export type NavPage = 'overview' | 'workspace' | 'accounts' | 'streams' | 'settings';

export type ViewMode = 'focus' | 'grid';

export type { GridPreset };

export interface Group {
  id: string;
  name: string;
}

export interface SlotExtension {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
}

export interface SlotScript {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
}

export type StreamPlatform = 'twitch' | 'kick';

export const MAX_STREAMS_PER_SLOT = 6;
export const MAX_CACHE_CLEAN_MINUTES = 10_080;

export interface SlotStream {
  id: string;
  platform: StreamPlatform;
  url: string;
  enabled: boolean;
}

export interface Slot {
  id: string;
  groupId: string;
  name: string;
  url: string;
  running: boolean;
  muted: boolean;
  ecoMode: EcoMode;
  zoomFactor: number;
  focusZoomFactor?: number;
  streams?: SlotStream[];
  extensions?: SlotExtension[];
  scripts?: SlotScript[];
}

export interface SlotRuntime {
  loading: boolean;
  crashed: boolean;
  warming: boolean;
  cpuPercent: number;
  memoryMB: number;
}

export interface ActivityLogItem {
  id: string;
  timestamp: number;
  type: 'start' | 'stop' | 'reload' | 'crash' | 'eco' | 'memory';
  slotName: string;
  message: string;
}

export interface Settings {
  closeToTray: boolean;
  openAtLogin: boolean;
  muteAll: boolean;
  autoReconnect: boolean;
  preventSleep: boolean;
  defaultEcoMode: EcoMode;
  memoryGuardMB: number;
  autoReloadMinutes: number;
  autoCacheCleanMinutes: number;
  twitchChannels: string[];
  kickChannels: string[];
}

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface UiState {
  activePage: NavPage;
  activeGroupId: string;
  activeSlotId: string | null;
  viewMode: ViewMode;
  gridPreset: GridPreset;
  windowBounds?: WindowBounds;
}

export interface AppConfig {
  schemaVersion?: number;
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
}

export type PlaybackState = 'watching' | 'buffering' | 'paused';
export type StreamState =
  'off' | 'waiting-account' | 'loading' | PlaybackState | 'no-channel' | 'crash-paused';

export interface StreamItemStatus {
  id: string;
  platform: StreamPlatform;
  url: string;
  activeUrl?: string;
  channel?: string;
  avatarUrl?: string;
  enabled: boolean;
  state: StreamState;
  videoHeight?: number;
  hasView?: boolean;
}

export interface SlotStreamStatus {
  twitchLoggedIn: boolean;
  twitchUser?: string;
  kickLoggedIn: boolean;
  kickUser?: string;
  googleSessionDetected: boolean;
  googleUser?: string;
  items: StreamItemStatus[];
}

export type LoginPlatform = StreamPlatform | 'google';

export type StreamHubSelection =
  { kind: 'stream'; streamId: string } | { kind: 'login'; platform: LoginPlatform };

export interface SlotOverviewInfo {
  pokemonName?: string;
  pokemonLevel?: number;
  pokemonSprite?: string;
  trainerLevel?: number;
  xpPercent?: number;
  xpPerHour?: string;
  goldPerHour?: string;
  startedAt?: number;
}

export interface AppSnapshot {
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
  runtime: Record<string, SlotRuntime>;
  streamStatus: Record<string, SlotStreamStatus>;
  overview?: Record<string, SlotOverviewInfo>;
  logs: ActivityLogItem[];
  totalCpu: number;
  totalMemoryMB: number;
}

export interface LayoutRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ecoPaused?: boolean;
}

export interface SlotMetrics {
  cpuPercent: number;
  memoryMB: number;
}

export interface MetricsUpdate {
  totalCpu: number;
  totalMemoryMB: number;
  slots: Record<string, SlotMetrics>;
}

export interface HubSlotInfo {
  id: string;
  name: string;
}

export interface HubSnapshot {
  slots: HubSlotInfo[];
  streamStatus: Record<string, SlotStreamStatus>;
}

export interface UpdateStatus {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
  currentVersion: string;
  version?: string;
  percent?: number;
  message?: string;
}

export interface SlotInput {
  groupId?: string;
  name: string;
  url: string;
  ecoMode?: EcoMode;
}
