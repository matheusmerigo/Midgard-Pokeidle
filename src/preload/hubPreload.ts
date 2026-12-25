import { contextBridge, ipcRenderer } from 'electron';
import type { HubSnapshot, StreamHubSelection, StreamPlatform } from '../shared/types';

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
  onStreamHubFocus: (
    callback: (payload: { slotId: string; selection?: StreamHubSelection }) => void,
  ) => {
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
  ): Promise<{ ok?: boolean; streamId?: string; error?: string }> =>
    ipcRenderer.invoke('midgard:addSlotStream', slotId, platform, rawUrlOrChannel),
  toggleSlotStream: (slotId: string, streamId: string, enabled?: boolean): Promise<void> =>
    ipcRenderer.invoke('midgard:toggleSlotStream', slotId, streamId, enabled),
  removeSlotStream: (slotId: string, streamId: string): Promise<void> =>
    ipcRenderer.invoke('midgard:removeSlotStream', slotId, streamId),
  controlStreamHubView: (
    slotId: string,
    selection: StreamHubSelection,
    action: 'back' | 'reload' | 'home',
  ): Promise<void> => ipcRenderer.invoke('midgard:controlStreamHubView', slotId, selection, action),
  streamHubMinimize: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubMinimize'),
  streamHubMaximize: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubMaximize'),
  streamHubClose: (): Promise<void> => ipcRenderer.invoke('midgard:streamHubClose'),
};

export type HubApi = typeof hubApi;
contextBridge.exposeInMainWorld('midgardHub', hubApi);
