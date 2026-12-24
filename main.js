const { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, powerSaveBlocker } = require("electron");
const path = require("path");

let win = null;
let endTimer = null;               // 時間到由主行程叫醒畫面
let blockerId = null;              // 計時中不讓螢幕關掉
const shortcutIssues = [];         // 註冊失敗的全域快捷鍵

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 420,
    minHeight: 320,
    title: "靜閱",
    frame: false,                 // 標題列由各風格自己畫
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 被別的視窗整個蓋住時讓畫面停下來省電；時間到改由主行程的 endTimer 通知，不會晚響
      backgroundThrottling: true,
      autoplayPolicy: "no-user-gesture-required"
    }
  });

  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    setTimer(false, 0);
    win = null;
  });

  // 全螢幕狀態可能由系統手勢改變，同步回畫面。
  win.on("enter-full-screen", () => send("fullscreen-changed", true));
  win.on("leave-full-screen", () => send("fullscreen-changed", false));

  win.loadFile("index.html");
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function setAlwaysOnTop(value) {
  if (!win || win.isDestroyed()) return false;
  win.setAlwaysOnTop(value, "screen-saver");
  return value;
}

// 計時中：擋住螢幕關閉與自動睡眠，並在結束時間叫醒畫面。暫停、結束、關窗就放開。
function setTimer(running, endAt) {
  clearTimeout(endTimer);
  endTimer = null;
  if (running && blockerId === null) blockerId = powerSaveBlocker.start("prevent-display-sleep");
  if (!running && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
  if (running) endTimer = setTimeout(() => send("timer-tick"), Math.max(0, endAt - Date.now()) + 20);
}

function registerGlobalShortcuts() {
  const bindings = {
    "Control+Alt+Space": () => send("global-shortcut", "toggle-run"),
    "Control+Alt+H": () => send("global-shortcut", "toggle-hide"),
    "Control+Alt+T": () => {
      if (!win || win.isDestroyed()) return;
      const next = !win.isAlwaysOnTop();
      setAlwaysOnTop(next);
      send("always-on-top-changed", next);
    }
  };

  for (const [accelerator, handler] of Object.entries(bindings)) {
    // 快捷鍵可能被別的程式佔用，註冊失敗不該讓程式起不來。
    const ok = globalShortcut.register(accelerator, handler);
    if (!ok) shortcutIssues.push(accelerator);
    if (!ok) console.warn(`全域快捷鍵註冊失敗（可能已被佔用）：${accelerator}`);
  }
}

ipcMain.handle("always-on-top:get", () => (win && !win.isDestroyed() ? win.isAlwaysOnTop() : false));

ipcMain.handle("always-on-top:toggle", () => {
  if (!win || win.isDestroyed()) return false;
  return setAlwaysOnTop(!win.isAlwaysOnTop());
});

ipcMain.handle("fullscreen:get", () => (win && !win.isDestroyed() ? win.isFullScreen() : false));

ipcMain.handle("fullscreen:toggle", () => {
  if (!win || win.isDestroyed()) return false;
  const next = !win.isFullScreen();
  win.setFullScreen(next);
  return next;
});

ipcMain.handle("timer:set", (_event, running, endAt) => {
  if (running === true && !Number.isFinite(endAt)) return;
  setTimer(running === true, endAt);
});

ipcMain.handle("shortcuts:issues", () => shortcutIssues);

ipcMain.handle("window:action", (_event, name) => {
  if (!win || win.isDestroyed()) return;
  if (name === "minimize") win.minimize();
  else if (name === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (name === "close") win.close();
});

// 已經開著就叫出原本的視窗，不開第二個
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();

app.on("second-instance", () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(() => {
  if (!primary) return;
  registerGlobalShortcuts();
  createWindow();
  powerMonitor.on("resume", () => send("timer-tick"));   // 手動睡眠後醒來，馬上對一次時間

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});
