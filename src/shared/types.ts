import type { GameReadiness } from './gameReadiness';
import type { GridPreset } from './grid';
import type { StreamOptimizationFlags } from './streamFlags';

export type EcoMode = 'normal' | 'eco';

export type NavPage = 'overview' | 'workspace' | 'accounts' | 'streams' | 'vote' | 'extensions' | 'settings';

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

export type ConnectionWatchMode = 'fixed' | 'list' | 'global';

export interface StreamConnection {
  id: string;
  platform: StreamPlatform;
  name: string;
  enabled: boolean;
  watchMode?: ConnectionWatchMode;
  channels?: string[];
  activeChannels?: string[];
}

export interface OfficialStreamChannel {
  platform: StreamPlatform;
  slug: string;
  name: string;
  live: boolean;
  pointsActive: boolean;
  viewers?: number;
}

export interface ConnectionAuthStatus {
  loggedIn: boolean;
  username?: string;
}

export const MAX_STREAMS_PER_SLOT = 6;
export const MAX_CACHE_CLEAN_MINUTES = 10_080;

export interface SlotStream {
  id: string;
  platform: StreamPlatform;
  url: string;
  enabled: boolean;
  connectionId?: string;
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
  focused: boolean;
  crashed: boolean;
  warming: boolean;
  cpuPercent: number;
  memoryMB: number;
}

export type SlotGameReadiness = GameReadiness;

export interface SlotGameAccountInfo {
  index: number;
  loading?: boolean;
  pokemonName?: string;
  pokemonLevel?: number;
  pokemonSprite?: string;
  pokemonTypes?: string[];
  pokemonPower?: string;
  pokemonPotential?: string;
  pokemonIv?: string;
  pokemonQuality?: string;
  pokemonGrade?: string;
  pokemonXpText?: string;
  pokemonXpPercent?: number;
  trainerName?: string;
  trainerSprite?: string;
  trainerLevel?: number;
  xpPercent?: number;
  trainerXpText?: string;
  trainerXpTooltip?: string;
  xpPerHour?: string;
  goldPerHour?: string;
  killsPerHour?: string;
  capturesPerHour?: string;
}

export interface SlotOverviewInfo {
  isMulti: boolean;
  accounts: SlotGameAccountInfo[];
}

export interface ActivityLogItem {
  id: string;
  timestamp: number;
  type: 'start' | 'stop' | 'reload' | 'crash' | 'eco' | 'memory';
  slotName: string;
  message: string;
}

export type BonusKind = 'xp' | 'capture' | 'shiny';

export interface AutoBonusSettings {
  enabled: boolean;
  minReserve: number;
  kinds: Record<BonusKind, boolean>;
}

export interface GameBonusStatus {
  active: Record<BonusKind, number | null>;
  updatedAt: number;
  outland?: boolean;
}

export interface ConnectionPointsStatus {
  balance?: number;
  channel?: string;
  updatedAt: number;
  lastRedeemedAt?: number;
  lastRedeemedKind?: BonusKind;
  lastError?: string;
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
  streamFlags?: StreamOptimizationFlags;
  autoBonus?: AutoBonusSettings;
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

export interface VoteAccount {
  id: string;
  name: string;
}

export interface AppConfig {
  schemaVersion?: number;
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
  connections?: StreamConnection[];
  voteAccounts?: VoteAccount[];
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
  live?: boolean;
  viewers?: number;
  hasView?: boolean;
  audioMuted?: boolean;
  connectionId?: string;
}

export interface SlotStreamStatus {
  twitchLoggedIn: boolean;
  twitchUser?: string;
  kickLoggedIn: boolean;
  kickUser?: string;
  googleSessionDetected: boolean;
  googleUser?: string;
  googleName?: string;
  googleAvatarUrl?: string;
  items: StreamItemStatus[];
}

export type LoginPlatform = StreamPlatform | 'google';

export type StreamHubSelection =
  | { kind: 'connection'; connectionId: string; channel?: string }
  | { kind: 'stream'; streamId: string }
  | { kind: 'login'; platform: LoginPlatform; connectionId?: string };

export type StreamHubControlAction = 'back' | 'reload' | 'home' | 'toggle-audio';
export type VoteControlAction = 'back' | 'reload' | 'home' | 'login' | 'clear-session';

export interface AppSnapshot {
  groups: Group[];
  slots: Slot[];
  ui: UiState;
  settings: Settings;
  connections: StreamConnection[];
  voteAccounts: VoteAccount[];
  connectionAuth: Record<string, ConnectionAuthStatus>;
  connectionStatus?: Record<string, StreamItemStatus>;
  connectionChannelStatus?: Record<string, Record<string, StreamItemStatus>>;
  connectionPoints?: Record<string, ConnectionPointsStatus>;
  gameBonus?: GameBonusStatus;
  officialStreams?: { twitch: OfficialStreamChannel[]; kick: OfficialStreamChannel[] };
  runtime: Record<string, SlotRuntime>;
  streamStatus: Record<string, SlotStreamStatus>;
  overview: Record<string, SlotOverviewInfo>;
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

export interface EcoSnapshotFrame {
  dataUrl: string;
  revision: number;
}

export type EcoSnapshotChanges = Record<string, EcoSnapshotFrame | null>;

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
  connections: StreamConnection[];
  voteAccounts: VoteAccount[];
  connectionAuth: Record<string, ConnectionAuthStatus>;
  connectionStatus?: Record<string, StreamItemStatus>;
  connectionChannelStatus?: Record<string, Record<string, StreamItemStatus>>;
  connectionPoints?: Record<string, ConnectionPointsStatus>;
  gameBonus?: GameBonusStatus;
  officialStreams?: { twitch: OfficialStreamChannel[]; kick: OfficialStreamChannel[] };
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
