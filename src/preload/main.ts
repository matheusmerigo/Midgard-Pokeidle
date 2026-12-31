import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSnapshot,
  ConnectionWatchMode,
  EcoMode,
  EcoSnapshotChanges,
  GridPreset,
  LayoutRect,
  MetricsUpdate,
  NavPage,
  Settings,
  SlotExtension,
  SlotInput,
  SlotScript,
  StreamConnection,
  StreamHubControlAction,
  StreamHubSelection,
  StreamPlatform,
  UpdateStatus,
  ViewMode,
  VoteAccount,
  VoteControlAction,
} from '../shared/types';

export interface MidgardApi {
  getSnapshot: () => Promise<AppSnapshot>;
  onState: (callback: (snapshot: AppSnapshot) => void) => () => void;
  onMetrics: (callback: (metrics: MetricsUpdate) => void) => () => void;
  onSnapshots: (callback: (snapshots: EcoSnapshotChanges) => void) => () => void;
  acknowledgeSnapshot: (id: string, revision: number) => Promise<void>;
  onHostFocus: (callback: (focused: boolean) => void) => () => void;
  getHostFocus: () => Promise<boolean>;
  setUi: (
    patch: Partial<{
      activePage: NavPage;
      activeGroupId: string;
      activeSlotId: string | null;
      viewMode: ViewMode;
      gridPreset: GridPreset;
    }>,
  ) => Promise<void>;
  setLayout: (rects: LayoutRect[], scale?: number) => Promise<void>;
  focusSlot: (id: string) => Promise<void>;
  addGroup: (name: string) => Promise<void>;
  renameGroup: (id: string, name: string) => Promise<void>;
  removeGroup: (id: string) => Promise<void>;
  addSlot: (input: SlotInput) => Promise<{ ok?: boolean; error?: string }>;
  updateSlot: (
    id: string,
    patch: Partial<
      SlotInput & {
        ecoMode: EcoMode;
        zoomFactor: number;
        focusZoomFactor: number;
        extensions: SlotExtension[];
        scripts: SlotScript[];
      }
    >,
  ) => Promise<{ ok?: boolean; error?: string }>;
  pickExtensionFolder: () => Promise<{
    ok?: boolean;
    canceled?: boolean;
    error?: string;
    name?: string;
    path?: string;
  }>;
  pickScriptFile: () => Promise<{
    ok?: boolean;
    canceled?: boolean;
    error?: string;
    name?: string;
    path?: string;
  }>;
  searchExtensions: (
    query: string,
  ) => Promise<{ ok?: boolean; error?: string; results?: { id: string; name: string; iconUrl?: string }[] }>;
  installWebStoreExtension: (
    idOrUrl: string,
    preferredName?: string,
  ) => Promise<{ ok?: boolean; error?: string; name?: string; path?: string }>;
  updateWebStoreExtension: (path: string) => Promise<{
    ok?: boolean;
    error?: string;
    updated?: boolean;
    name?: string;
    path?: string;
    version?: string;
  }>;
  checkExtensionUpdate: (path: string) => Promise<{ available?: boolean; error?: string }>;
  getExtensionsMeta: (
    paths: string[],
  ) => Promise<Record<string, { name?: string; icon?: string; version?: string; managed?: boolean }>>;
  openStreamHub: (slotId: string, selection?: StreamHubSelection) => Promise<void>;
  setStreamHubView: (
    slotId: string | null,
    selection: StreamHubSelection | null,
    rect: { x: number; y: number; width: number; height: number } | null,
  ) => Promise<void>;
  controlStreamHubView: (
    slotId: string,
    selection: StreamHubSelection,
    action: StreamHubControlAction,
  ) => Promise<void>;
  setVoteView: (
    accountId: string | null,
    url: string | null,
    rect: { x: number; y: number; width: number; height: number } | null,
  ) => Promise<void>;
  controlVoteView: (accountId: string, action: VoteControlAction, url?: string) => Promise<void>;
  addVoteAccount: (name?: string) => Promise<VoteAccount>;
  renameVoteAccount: (accountId: string, name: string) => Promise<boolean>;
  reorderVoteAccount: (accountId: string, toIndex: number) => Promise<boolean>;
  removeVoteAccount: (accountId: string) => Promise<boolean>;
  getVoteAuthStatus: () => Promise<Record<string, boolean>>;
  onVoteAuthChanged: (callback: (accountId: string, loggedIn: boolean) => void) => () => void;
  addSlotStream: (
    slotId: string,
    platform: StreamPlatform,
    rawUrlOrChannel: string,
    connectionId?: string,
  ) => Promise<{ ok?: boolean; streamId?: string; error?: string }>;
  toggleSlotStream: (slotId: string, streamId: string, enabled?: boolean) => Promise<void>;
  updateSlotStream: (
    slotId: string,
    streamId: string,
    patch: { connectionId?: string | null },
  ) => Promise<boolean>;
  addStreamConnection: (platform: StreamPlatform) => Promise<StreamConnection | null>;
  renameStreamConnection: (connectionId: string, name: string) => Promise<boolean>;
  reorderStreamConnection: (connectionId: string, toIndex: number) => Promise<boolean>;
  updateStreamConnection: (
    connectionId: string,
    patch: {
      name?: string;
      enabled?: boolean;
      watchMode?: ConnectionWatchMode;
      channels?: string[];
      activeChannels?: string[];
    },
  ) => Promise<boolean>;
  removeStreamConnection: (connectionId: string) => Promise<boolean>;
  removeSlotStream: (slotId: string, streamId: string) => Promise<void>;
  refreshStreamAuth: (id: string) => Promise<void>;
  removeSlot: (id: string) => Promise<void>;
  reorderSlot: (id: string, toIndex: number) => Promise<void>;
  clearSlotData: (id: string) => Promise<void>;
  toggleSlotRunning: (id: string, running?: boolean) => Promise<void>;
  setSlotsRunning: (ids: string[], running: boolean) => Promise<void>;
  reloadSlot: (id: string) => Promise<void>;
  toggleSlotMute: (id: string) => Promise<void>;
  cycleEcoMode: (id: string) => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  clearAllCache: () => Promise<{ clearedSlots: number; freedMB: number }>;
  getUpdateStatus: () => Promise<UpdateStatus>;
  checkForUpdates: () => Promise<UpdateStatus>;
  downloadUpdate: () => Promise<UpdateStatus>;
  installUpdate: () => Promise<boolean>;
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void;
  exportConfig: () => Promise<{ ok?: boolean; canceled?: boolean; path?: string; error?: string }>;
  importConfig: () => Promise<{
    ok?: boolean;
    canceled?: boolean;
    groups?: number;
    slots?: number;
    error?: string;
  }>;
  winMinimize: () => Promise<void>;
  winMaximize: () => Promise<void>;
  winClose: () => Promise<void>;
  onMaximized: (callback: (maximized: boolean) => void) => () => void;
  onMeasureWorkspace: (callback: () => void) => () => void;
}

const api: MidgardApi = {
  getSnapshot: () => ipcRenderer.invoke('midgard:getSnapshot'),
  onState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot) => callback(snapshot);
    ipcRenderer.on('midgard:state', handler);
    return () => ipcRenderer.removeListener('midgard:state', handler);
  },
  onMetrics: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, metrics: MetricsUpdate) => callback(metrics);
    ipcRenderer.on('midgard:metrics', handler);
    return () => ipcRenderer.removeListener('midgard:metrics', handler);
  },
  onSnapshots: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshots: EcoSnapshotChanges) => callback(snapshots);
    ipcRenderer.on('midgard:snapshots', handler);
    return () => ipcRenderer.removeListener('midgard:snapshots', handler);
  },
  acknowledgeSnapshot: (id, revision) => ipcRenderer.invoke('midgard:acknowledgeSnapshot', id, revision),
  onHostFocus: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, focused: boolean) => callback(focused);
    ipcRenderer.on('midgard:hostFocus', handler);
    return () => ipcRenderer.removeListener('midgard:hostFocus', handler);
  },
  getHostFocus: () => ipcRenderer.invoke('midgard:getHostFocus'),
  setUi: (patch) => ipcRenderer.invoke('midgard:setUi', patch),
  setLayout: (rects, scale) => ipcRenderer.invoke('midgard:setLayout', rects, scale),
  focusSlot: (id) => ipcRenderer.invoke('midgard:focusSlot', id),
  addGroup: (name) => ipcRenderer.invoke('midgard:addGroup', name),
  renameGroup: (id, name) => ipcRenderer.invoke('midgard:renameGroup', id, name),
  removeGroup: (id) => ipcRenderer.invoke('midgard:removeGroup', id),
  addSlot: (input) => ipcRenderer.invoke('midgard:addSlot', input),
  updateSlot: (id, patch) => ipcRenderer.invoke('midgard:updateSlot', id, patch),
  pickExtensionFolder: () => ipcRenderer.invoke('midgard:pickExtensionFolder'),
  pickScriptFile: () => ipcRenderer.invoke('midgard:pickScriptFile'),
  searchExtensions: (query) => ipcRenderer.invoke('midgard:searchExtensions', query),
  installWebStoreExtension: (idOrUrl, preferredName) =>
    ipcRenderer.invoke('midgard:installWebStoreExtension', idOrUrl, preferredName),
  updateWebStoreExtension: (path) => ipcRenderer.invoke('midgard:updateWebStoreExtension', path),
  checkExtensionUpdate: (path) => ipcRenderer.invoke('midgard:checkExtensionUpdate', path),
  getExtensionsMeta: (paths) => ipcRenderer.invoke('midgard:getExtensionsMeta', paths),
  openStreamHub: (slotId, selection) => ipcRenderer.invoke('midgard:openStreamHub', slotId, selection),
  setStreamHubView: (slotId, selection, rect) =>
    ipcRenderer.invoke('midgard:setStreamHubView', slotId, selection, rect),
  controlStreamHubView: (slotId, selection, action) =>
    ipcRenderer.invoke('midgard:controlStreamHubView', slotId, selection, action),
  setVoteView: (accountId, url, rect) => ipcRenderer.invoke('midgard:setVoteView', accountId, url, rect),
  controlVoteView: (accountId, action, url) =>
    ipcRenderer.invoke('midgard:controlVoteView', accountId, action, url),
  addVoteAccount: (name) => ipcRenderer.invoke('midgard:addVoteAccount', name),
  renameVoteAccount: (accountId, name) => ipcRenderer.invoke('midgard:renameVoteAccount', accountId, name),
  reorderVoteAccount: (accountId, toIndex) =>
    ipcRenderer.invoke('midgard:reorderVoteAccount', accountId, toIndex),
  removeVoteAccount: (accountId) => ipcRenderer.invoke('midgard:removeVoteAccount', accountId),
  getVoteAuthStatus: () => ipcRenderer.invoke('midgard:getVoteAuthStatus'),
  onVoteAuthChanged: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, accountId: string, loggedIn: boolean) =>
      callback(accountId, loggedIn);
    ipcRenderer.on('midgard:voteAuthChanged', handler);
    return () => ipcRenderer.removeListener('midgard:voteAuthChanged', handler);
  },
  addSlotStream: (slotId, platform, rawUrlOrChannel, connectionId) =>
    ipcRenderer.invoke('midgard:addSlotStream', slotId, platform, rawUrlOrChannel, connectionId),
  toggleSlotStream: (slotId, streamId, enabled) =>
    ipcRenderer.invoke('midgard:toggleSlotStream', slotId, streamId, enabled),
  updateSlotStream: (slotId, streamId, patch) =>
    ipcRenderer.invoke('midgard:updateSlotStream', slotId, streamId, patch),
  addStreamConnection: (platform) => ipcRenderer.invoke('midgard:addStreamConnection', platform),
  renameStreamConnection: (connectionId, name) =>
    ipcRenderer.invoke('midgard:renameStreamConnection', connectionId, name),
  reorderStreamConnection: (connectionId, toIndex) =>
    ipcRenderer.invoke('midgard:reorderStreamConnection', connectionId, toIndex),
  updateStreamConnection: (connectionId, patch) =>
    ipcRenderer.invoke('midgard:updateStreamConnection', connectionId, patch),
  removeStreamConnection: (connectionId) =>
    ipcRenderer.invoke('midgard:removeStreamConnection', connectionId),
  removeSlotStream: (slotId, streamId) => ipcRenderer.invoke('midgard:removeSlotStream', slotId, streamId),
  refreshStreamAuth: (id) => ipcRenderer.invoke('midgard:refreshStreamAuth', id),
  removeSlot: (id) => ipcRenderer.invoke('midgard:removeSlot', id),
  reorderSlot: (id, toIndex) => ipcRenderer.invoke('midgard:reorderSlot', id, toIndex),
  clearSlotData: (id) => ipcRenderer.invoke('midgard:clearSlotData', id),
  toggleSlotRunning: (id, running) => ipcRenderer.invoke('midgard:toggleSlotRunning', id, running),
  setSlotsRunning: (ids, running) => ipcRenderer.invoke('midgard:setSlotsRunning', ids, running),
  reloadSlot: (id) => ipcRenderer.invoke('midgard:reloadSlot', id),
  toggleSlotMute: (id) => ipcRenderer.invoke('midgard:toggleSlotMute', id),
  cycleEcoMode: (id) => ipcRenderer.invoke('midgard:cycleEcoMode', id),
  updateSettings: (patch) => ipcRenderer.invoke('midgard:updateSettings', patch),
  clearAllCache: () => ipcRenderer.invoke('midgard:clearAllCache'),
  getUpdateStatus: () => ipcRenderer.invoke('midgard:getUpdateStatus'),
  checkForUpdates: () => ipcRenderer.invoke('midgard:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('midgard:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('midgard:installUpdate'),
  onUpdateStatus: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, status: UpdateStatus) => callback(status);
    ipcRenderer.on('midgard:updateStatus', handler);
    return () => ipcRenderer.removeListener('midgard:updateStatus', handler);
  },
  exportConfig: () => ipcRenderer.invoke('midgard:exportConfig'),
  importConfig: () => ipcRenderer.invoke('midgard:importConfig'),
  winMinimize: () => ipcRenderer.invoke('midgard:winMinimize'),
  winMaximize: () => ipcRenderer.invoke('midgard:winMaximize'),
  winClose: () => ipcRenderer.invoke('midgard:winClose'),
  onMeasureWorkspace: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('midgard:measureWorkspace', handler);
    return () => ipcRenderer.removeListener('midgard:measureWorkspace', handler);
  },
  onMaximized: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
    ipcRenderer.on('midgard:maximized', handler);
    return () => ipcRenderer.removeListener('midgard:maximized', handler);
  },
};

contextBridge.exposeInMainWorld('midgard', api);
