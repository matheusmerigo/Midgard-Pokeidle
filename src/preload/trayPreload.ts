import { contextBridge, ipcRenderer } from 'electron';

export type TrayAction = 'toggle-window' | 'toggle-mute-all' | 'toggle-all-running' | 'focus-slot' | 'quit';

export interface MidgardTrayApi {
  act: (action: TrayAction, slotId?: string) => void;
  close: () => void;
}

const api: MidgardTrayApi = {
  act: (action, slotId) => ipcRenderer.send('midgard:trayAction', action, slotId),
  close: () => ipcRenderer.send('midgard:trayClose'),
};

contextBridge.exposeInMainWorld('midgardTray', api);
