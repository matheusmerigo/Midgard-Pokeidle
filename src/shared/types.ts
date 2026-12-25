export type EcoMode = 'normal' | 'eco';

export type NavPage = 'overview' | 'workspace' | 'accounts' | 'settings';

export type ViewMode = 'focus' | 'grid';

export type GridPreset = 'auto' | `${number}x${number}`;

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
  proxy?: string;
  twitchUrl?: string;
  twitchEnabled?: boolean;
  kickUrl?: string;
  kickEnabled?: boolean;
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

export interface MetricsPoint {
  timestamp: number;
  totalCpu: number;
  totalMemoryMB: number;
  activeCount: number;
}

export interface Settings {
  closeToTray: boolean;
  openAtLogin: boolean;
  muteAll: boolean;
  autoReconnect: boolean;
  preventSleep: boolean;
  defaultEcoMode: EcoMode;
  memoryGuardMB: number;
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
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
}

export type StreamState = 'off' | 'waiting-account' | 'loading' | 'watching' | 'no-channel';

export interface StreamPlatformStatus {
  loggedIn: boolean;
  activeUrl?: string;
  channel?: string;
  state: StreamState;
}

export interface SlotStreamStatus {
  twitch: StreamPlatformStatus;
  kick: StreamPlatformStatus;
}

export interface AppSnapshot {
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
  runtime: Record<string, SlotRuntime>;
  streamStatus: Record<string, SlotStreamStatus>;
  metricsHistory: MetricsPoint[];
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

export interface SlotInput {
  groupId?: string;
  name: string;
  url: string;
  ecoMode?: EcoMode;
  proxy?: string;
  twitchUrl?: string;
  twitchEnabled?: boolean;
  kickUrl?: string;
  kickEnabled?: boolean;
}
