const { contextBridge, ipcRenderer } = require('electron');
const { createBackendBinaryPreload } = require('./backend-binary-preload');

const backendBinaryPreload = createBackendBinaryPreload({ ipcRenderer });

contextBridge.exposeInMainWorld('electronAPI', {
  identityRequest: (request) => ipcRenderer.invoke('identity:request', request),
  clearIdentitySession: () => ipcRenderer.invoke('identity:clear-session'),
  startNotificationStream: () => ipcRenderer.invoke('identity:notification-stream:start'),
  stopNotificationStream: () => ipcRenderer.invoke('identity:notification-stream:stop'),
  onNotificationSignal: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, signal) => callback(signal);
    ipcRenderer.on('identity:notification-signal', listener);
    return () => ipcRenderer.removeListener('identity:notification-signal', listener);
  },
  showDesktopNotification: (request) => ipcRenderer.invoke('desktop-notification:show', request),
  onAppNavigate: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, path) => callback(path);
    ipcRenderer.on('app:navigate', listener);
    return () => ipcRenderer.removeListener('app:navigate', listener);
  },
  backendJsonRequest: (request) => ipcRenderer.invoke('backend:json-request', request),
  backendMultipartRequest: backendBinaryPreload.backendMultipartRequest,
  backendBlobRequest: backendBinaryPreload.backendBlobRequest,
  backendFileDownload: backendBinaryPreload.backendFileDownload,
  getRemoteBackendUrl: () => ipcRenderer.invoke('get-remote-backend-url'),
  getBackendUrl: () => ipcRenderer.invoke('get-backend-url'),
  startBackendServer: () => ipcRenderer.invoke('start-backend-server'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  openManualDownload: () => ipcRenderer.invoke('open-manual-download'),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') {
      return () => {};
    }

    const listener = (_event, status) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => {
      ipcRenderer.removeListener('update-status', listener);
    };
  },
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  recordDiagnosticEvent: (event) => ipcRenderer.invoke('record-diagnostic-event', event),
  getRunObserverContext: () => ipcRenderer.invoke('run-observer:get-context'),
  collectRunDiagnostic: (input) => ipcRenderer.invoke('run-observer:collect-diagnostic', input),
  listPendingRunDiagnostics: (limit) => ipcRenderer.invoke('run-observer:list-pending-diagnostics', limit),
  acknowledgeRunDiagnostic: (bundleId) => ipcRenderer.invoke('run-observer:ack-diagnostic', bundleId),
  exportDiagnosticsPackage: () => ipcRenderer.invoke('export-diagnostics-package'),
  getExternalModules: () => ipcRenderer.invoke('get-external-modules'),
  launchExternalModule: (moduleId) => ipcRenderer.invoke('launch-external-module', moduleId),
  getBrowserPlugins: () => ipcRenderer.invoke('get-browser-plugins'),
  launchBrowserPlugin: (pluginId) => ipcRenderer.invoke('launch-browser-plugin', pluginId),
  getAutomationApps: () => ipcRenderer.invoke('get-automation-apps'),
  launchAutomationApp: (appId, options) => ipcRenderer.invoke('launch-automation-app', appId, {
    forceUpdate: Boolean(options && typeof options === 'object' && options.forceUpdate),
    automationModuleManifestUrl: options && typeof options === 'object'
      ? String(options.automationModuleManifestUrl || '').trim()
      : '',
  }),
  stopAutomationApp: (appId) => ipcRenderer.invoke('stop-automation-app', appId),
  selectDirectory: (options) => ipcRenderer.invoke('select-directory', options),
  launchAdidasMaterialCollector: () => ipcRenderer.invoke('launch-adidas-material-collector')
});
