const { contextBridge, ipcRenderer } = require('electron');
const subscribe = (key, callback) => {
  const listener = (_, value) => callback(value);
  ipcRenderer.on(key, listener);
  return () => ipcRenderer.removeListener(key, listener);
};
contextBridge.exposeInMainWorld('midgard', {
  getSnapshot: () => ipcRenderer.invoke('snapshot'),
  onState: (cb) => subscribe('state', cb),
  onSnapshots: (cb) => subscribe('images', cb),
  onMetrics: (cb) => subscribe('metrics', cb),
  onMaximized: (cb) => subscribe('max', cb),
  onHostFocus: (cb) => subscribe('host-focus', cb),
  getHostFocus: () => Promise.resolve(false),
  onMeasureWorkspace: (cb) => subscribe('midgard:measureWorkspace', cb),
  setLayout: (rects, scale) => ipcRenderer.send('layout', rects, scale),
  setUi: (patch) => ipcRenderer.send('ui', patch),
});
