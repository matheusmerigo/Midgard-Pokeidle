import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSnapshot,
  EcoMode,
  GridPreset,
  LayoutRect,
  NavPage,
  Settings,
  SlotInput,
  ViewMode,
} from '../shared/types';

export interface MidgardApi {
  getSnapshot: () => Promise<AppSnapshot>;
  onState: (callback: (snapshot: AppSnapshot) => void) => () => void;
  onSnapshots: (callback: (snapshots: Record<string, string>) => void) => () => void;
  setUi: (
    patch: Partial<{
      activePage: NavPage;
      activeGroupId: string;
      activeSlotId: string | null;
      viewMode: ViewMode;
      gridPreset: GridPreset;
    }>,
  ) => Promise<void>;
  setLayout: (rects: LayoutRect[]) => Promise<void>;
  popupSelect: (req: {
    x: number;
    y: number;
    minWidth: number;
    centered?: boolean;
    visualGrid?: boolean;
    value: string;
    options: { value: string; label: string; cols?: number; rows?: number }[];
  }) => Promise<string | null>;
  addGroup: (name: string) => Promise<void>;
  renameGroup: (id: string, name: string) => Promise<void>;
  removeGroup: (id: string) => Promise<{ error?: string } | void>;
  addSlot: (input: SlotInput) => Promise<{ ok?: boolean; error?: string }>;
  updateSlot: (
    id: string,
    patch: Partial<SlotInput & { ecoMode: EcoMode; zoomFactor: number }>,
  ) => Promise<{ ok?: boolean; error?: string }>;
  openStreamWindow: (id: string, platform: 'twitch' | 'kick', url?: string) => Promise<void>;
  removeSlot: (id: string) => Promise<void>;
  reorderSlot: (id: string, toIndex: number) => Promise<void>;
  clearSlotData: (id: string) => Promise<void>;
  toggleSlotRunning: (id: string, running?: boolean) => Promise<void>;
  reloadSlot: (id: string) => Promise<void>;
  toggleSlotMute: (id: string) => Promise<void>;
  cycleEcoMode: (id: string) => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  winMinimize: () => Promise<void>;
  winMaximize: () => Promise<void>;
  winClose: () => Promise<void>;
  onMaximized: (callback: (maximized: boolean) => void) => () => void;
}

const api: MidgardApi = {
  getSnapshot: () => ipcRenderer.invoke('midgard:getSnapshot'),
  onState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot) => callback(snapshot);
    ipcRenderer.on('midgard:state', handler);
    return () => ipcRenderer.removeListener('midgard:state', handler);
  },
  onSnapshots: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshots: Record<string, string>) => callback(snapshots);
    ipcRenderer.on('midgard:snapshots', handler);
    return () => ipcRenderer.removeListener('midgard:snapshots', handler);
  },
  setUi: (patch) => ipcRenderer.invoke('midgard:setUi', patch),
  setLayout: (rects) => ipcRenderer.invoke('midgard:setLayout', rects),
  popupSelect: (req) => ipcRenderer.invoke('midgard:popupSelect', req),
  addGroup: (name) => ipcRenderer.invoke('midgard:addGroup', name),
  renameGroup: (id, name) => ipcRenderer.invoke('midgard:renameGroup', id, name),
  removeGroup: (id) => ipcRenderer.invoke('midgard:removeGroup', id),
  addSlot: (input) => ipcRenderer.invoke('midgard:addSlot', input),
  updateSlot: (id, patch) => ipcRenderer.invoke('midgard:updateSlot', id, patch),
  openStreamWindow: (id, platform, url) => ipcRenderer.invoke('midgard:openStreamWindow', id, platform, url),
  removeSlot: (id) => ipcRenderer.invoke('midgard:removeSlot', id),
  reorderSlot: (id, toIndex) => ipcRenderer.invoke('midgard:reorderSlot', id, toIndex),
  clearSlotData: (id) => ipcRenderer.invoke('midgard:clearSlotData', id),
  toggleSlotRunning: (id, running) => ipcRenderer.invoke('midgard:toggleSlotRunning', id, running),
  reloadSlot: (id) => ipcRenderer.invoke('midgard:reloadSlot', id),
  toggleSlotMute: (id) => ipcRenderer.invoke('midgard:toggleSlotMute', id),
  cycleEcoMode: (id) => ipcRenderer.invoke('midgard:cycleEcoMode', id),
  updateSettings: (patch) => ipcRenderer.invoke('midgard:updateSettings', patch),
  winMinimize: () => ipcRenderer.invoke('midgard:winMinimize'),
  winMaximize: () => ipcRenderer.invoke('midgard:winMaximize'),
  winClose: () => ipcRenderer.invoke('midgard:winClose'),
  onMaximized: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
    ipcRenderer.on('midgard:maximized', handler);
    return () => ipcRenderer.removeListener('midgard:maximized', handler);
  },
};

contextBridge.exposeInMainWorld('midgard', api);
