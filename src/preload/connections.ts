import { contextBridge, ipcRenderer } from 'electron';
import type {
  ConnectionWatchMode,
  HubSnapshot,
  StreamConnection,
  StreamHubControlAction,
  StreamHubSelection,
  StreamPlatform,
} from '../shared/types';

// Reduced IPC surface exposed exclusively to the Stream Hub window.
const hubApi = {
  getSnapshot: (): Promise<HubSnapshot> => ipcRenderer.invoke('midgard:getHubSnapshot'),
  onState: (callback: (snapshot: HubSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: HubSnapshot) => callback(snapshot);
    ipcRenderer.on('midgard:hubState', handler);
    return () => ipcRenderer.removeListener('midgard:hubState', handler);
  },
  onStreamHubMaximized: (callback: (maximized: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, maximized: boolean) => callback(maximized);
    ipcRenderer.on('midgard:streamHubMaximized', handler);
    return () => ipcRenderer.removeListener('midgard:streamHubMaximized', handler);
  },
  onStreamHubFocus: (callback: (payload: { slotId: string; selection?: StreamHubSelection }) => void) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { slotId: string; selection?: StreamHubSelection },
    ) => callback(payload);
    ipcRenderer.on('midgard:streamHubFocus', handler);
    return () => ipcRenderer.removeListener('midgard:streamHubFocus', handler);
  },
  refreshStreamAuth: (id: string): Promise<void> => ipcRenderer.invoke('midgard:refreshStreamAuth', id),
  setStreamHubView: (
    slotId: string | null,
    selection: StreamHubSelection | null,
    rect: { x: number; y: number; width: number; height: number } | null,
  ): Promise<void> => ipcRenderer.invoke('midgard:setStreamHubView', slotId, selection, rect),
  addSlotStream: (
    slotId: string,
    platform: StreamPlatform,
    rawUrlOrChannel: string,
    connectionId?: string,
  ): Promise<{ ok?: boolean; streamId?: string; error?: string }> =>
    ipcRenderer.invoke('midgard:addSlotStream', slotId, platform, rawUrlOrChannel, connectionId),
  toggleSlotStream: (slotId: string, streamId: string, enabled?: boolean): Promise<void> =>
    ipcRenderer.invoke('midgard:toggleSlotStream', slotId, streamId, enabled),
  updateSlotStream: (
    slotId: string,
    streamId: string,
    patch: { connectionId?: string | null },
  ): Promise<boolean> => ipcRenderer.invoke('midgard:updateSlotStream', slotId, streamId, patch),
  addStreamConnection: (platform: StreamPlatform): Promise<StreamConnection | null> =>
    ipcRenderer.invoke('midgard:addStreamConnection', platform),
  renameStreamConnection: (connectionId: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke('midgard:renameStreamConnection', connectionId, name),
  reorderStreamConnection: (connectionId: string, toIndex: number): Promise<boolean> =>
    ipcRenderer.invoke('midgard:reorderStreamConnection', connectionId, toIndex),
  updateStreamConnection: (
    connectionId: string,
    patch: {
      name?: string;
      enabled?: boolean;
      watchMode?: ConnectionWatchMode;
      channels?: string[];
      activeChannels?: string[];
    },
  ): Promise<boolean> => ipcRenderer.invoke('midgard:updateStreamConnection', connectionId, patch),
  removeStreamConnection: (connectionId: string): Promise<boolean> =>
    ipcRenderer.invoke('midgard:removeStreamConnection', connectionId),
  removeSlotStream: (slotId: string, streamId: string): Promise<void> =>
    ipcRenderer.invoke('midgard:removeSlotStream', slotId, streamId),
  controlStreamHubView: (
    slotId: string,
    selection: StreamHubSelection,
    action: StreamHubControlAction,
  ): Promise<void> => ipcRenderer.invoke('midgard:controlStreamHubView', slotId, selection, action),
  streamHubMinimize: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubMinimize'),
  streamHubMaximize: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubMaximize'),
  streamHubClose: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubClose'),
};

export type HubApi = typeof hubApi;
contextBridge.exposeInMainWorld('midgardHub', hubApi);
