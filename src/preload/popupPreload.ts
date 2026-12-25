import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('midgardPopup', {
  pick: (value: string | null) => ipcRenderer.send('midgard:popupPick', value),
});
