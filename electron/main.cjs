const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const { startService, stopService } = require('./service.cjs');

let mainWindow;

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1040,
    minHeight: 700,
    backgroundColor: '#0d1014',
    title: 'GlowWeb Console',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  // A renderer-initiated WebUSB request is prompted only after the operator clicks
  // Connect. Restrict the chooser to the standard Anyma uDMX USB identity.
  mainWindow.webContents.session.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    const candidate = details.deviceList.find((device) => device.vendorId === 0x16c0 && device.productId === 0x05dc);
    callback(candidate ? candidate.deviceId : '');
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.GLOW_DEV_URL;
  if (devUrl) await mainWindow.loadURL(devUrl);
  else await mainWindow.loadURL('http://127.0.0.1:8787');
}

app.whenReady().then(async () => {
  await startService({ dataPath: path.join(app.getPath('userData'), 'glow-state.json') });
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => stopService());
