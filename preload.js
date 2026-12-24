const { contextBridge, ipcRenderer } = require("electron");

// 渲染層唯一的對外窗口。只暴露這幾個動作，不轉發任意 channel。
contextBridge.exposeInMainWorld("desktop", {
  getAlwaysOnTop: () => ipcRenderer.invoke("always-on-top:get"),
  toggleAlwaysOnTop: () => ipcRenderer.invoke("always-on-top:toggle"),

  getFullScreen: () => ipcRenderer.invoke("fullscreen:get"),
  toggleFullScreen: () => ipcRenderer.invoke("fullscreen:toggle"),

  // name 為 "minimize"、"maximize" 或 "close"
  windowAction: (name) => ipcRenderer.invoke("window:action", name),

  // 計時狀態：主行程據此擋住睡眠，並在 endAt 用 timer-tick 叫醒畫面
  setTimer: (running, endAt) => ipcRenderer.invoke("timer:set", running, endAt),
  onTimerTick: (callback) => {
    ipcRenderer.on("timer-tick", () => callback());
  },

  // 註冊失敗的全域快捷鍵，例如 ["Control+Alt+T"]
  getShortcutIssues: () => ipcRenderer.invoke("shortcuts:issues"),

  // 主行程的 globalShortcut 觸發時回呼，name 為 "toggle-run" 或 "toggle-hide"
  onGlobalShortcut: (callback) => {
    ipcRenderer.on("global-shortcut", (_event, name) => callback(name));
  },
  onAlwaysOnTopChanged: (callback) => {
    ipcRenderer.on("always-on-top-changed", (_event, value) => callback(value));
  },
  onFullScreenChanged: (callback) => {
    ipcRenderer.on("fullscreen-changed", (_event, value) => callback(value));
  }
});
