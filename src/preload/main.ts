import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSnapshot,
  EcoMode,
  GridPreset,
  LayoutRect,
  MetricsUpdate,
  NavPage,
  Settings,
  SlotExtension,
  SlotInput,
  SlotScript,
  StreamConnection,
  StreamHubSelection,
  StreamPlatform,
  UpdateStatus,
  ViewMode,
} from '../shared/types';

export interface MidgardApi {
  getSnapshot: () => Promise<AppSnapshot>;
  onState: (callback: (snapshot: AppSnapshot) => void) => () => void;
  onMetrics: (callback: (metrics: MetricsUpdate) => void) => () => void;
  onSnapshots: (callback: (snapshots: Record<string, string | null>) => void) => () => void;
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
  getExtensionsMeta: (
    paths: string[],
  ) => Promise<Record<string, { name?: string; icon?: string; version?: string }>>;
  openStreamHub: (slotId: string, selection?: StreamHubSelection) => Promise<void>;
  setStreamHubView: (
    slotId: string | null,
    selection: StreamHubSelection | null,
    rect: { x: number; y: number; width: number; height: number } | null,
  ) => Promise<void>;
  controlStreamHubView: (
    slotId: string,
    selection: StreamHubSelection,
    action: 'back' | 'reload' | 'home',
  ) => Promise<void>;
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
    patch: { playerMode?: 'page' | 'embed'; connectionId?: string | null },
  ) => Promise<boolean>;
  addStreamConnection: (platform: StreamPlatform) => Promise<StreamConnection | null>;
  renameStreamConnection: (connectionId: string, name: string) => Promise<boolean>;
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
    const handler = (_event: Electron.IpcRendererEvent, snapshots: Record<string, string | null>) =>
      callback(snapshots);
    ipcRenderer.on('midgard:snapshots', handler);
    return () => ipcRenderer.removeListener('midgard:snapshots', handler);
  },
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
  getExtensionsMeta: (paths) => ipcRenderer.invoke('midgard:getExtensionsMeta', paths),
  openStreamHub: (slotId, selection) => ipcRenderer.invoke('midgard:openStreamHub', slotId, selection),
  setStreamHubView: (slotId, selection, rect) =>
    ipcRenderer.invoke('midgard:setStreamHubView', slotId, selection, rect),
  controlStreamHubView: (slotId, selection, action) =>
    ipcRenderer.invoke('midgard:controlStreamHubView', slotId, selection, action),
  addSlotStream: (slotId, platform, rawUrlOrChannel, connectionId) =>
    ipcRenderer.invoke('midgard:addSlotStream', slotId, platform, rawUrlOrChannel, connectionId),
  toggleSlotStream: (slotId, streamId, enabled) =>
    ipcRenderer.invoke('midgard:toggleSlotStream', slotId, streamId, enabled),
  updateSlotStream: (slotId, streamId, patch) =>
    ipcRenderer.invoke('midgard:updateSlotStream', slotId, streamId, patch),
  addStreamConnection: (platform) => ipcRenderer.invoke('midgard:addStreamConnection', platform),
  renameStreamConnection: (connectionId, name) =>
    ipcRenderer.invoke('midgard:renameStreamConnection', connectionId, name),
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
