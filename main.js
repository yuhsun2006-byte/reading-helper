const { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, powerSaveBlocker, screen } = require("electron");
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

let win = null;
let endTimer = null;               // 時間到由主行程叫醒畫面
let blockerId = null;              // 計時中不讓螢幕關掉
const shortcutIssues = [];         // 註冊失敗的全域快捷鍵
let glass = false;                 // 目前視窗是不是透明的（「透明」場景）
let filled = null;                 // 透明視窗鋪滿螢幕前的大小
let tidy = false;                  // 透明場景要不要收起同螢幕的其他視窗
let stowed = [];                   // 被我們縮小的視窗，離開時照原本的狀態打開
let chores = Promise.resolve();    // 收起和還原排隊做，切來切去才不會打架

// 透明與否只能在建立視窗時決定，所以要先記著上次是哪一種
const memo = () => path.join(app.getPath("userData"), "window.json");
function readGlass() {
  try { return JSON.parse(fs.readFileSync(memo(), "utf8")).glass === true; } catch (e) { return false; }
}

function createWindow(resume, bounds) {
  const w = win = new BrowserWindow({
    width: 1000,
    height: 720,
    ...bounds,
    minWidth: 420,
    minHeight: 320,
    title: "靜閱",
    frame: false,                 // 標題列由各風格自己畫
    transparent: glass,
    backgroundColor: glass ? "#00000000" : "#000000",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: ["--jy-boot=" + encodeURIComponent(JSON.stringify({ glass, resume: resume || null }))],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 被別的視窗整個蓋住時讓畫面停下來省電；時間到改由主行程的 endTimer 通知，不會晚響
      backgroundThrottling: true,
      autoplayPolicy: "no-user-gesture-required"
    }
  });

  w.once("ready-to-show", () => w.show());
  w.on("closed", () => {
    if (win !== w) return;         // 換成另一種視窗時，舊的關掉不影響新的
    setTimer(false, 0);
    win = null;
  });

  // 全螢幕狀態可能由系統手勢改變，同步回畫面。
  w.on("enter-full-screen", () => send("fullscreen-changed", true));
  w.on("leave-full-screen", () => send("fullscreen-changed", false));

  w.loadFile("index.html");
  return w;
}

// 螢幕縮放不是整數倍時，無邊框視窗每設定一次大小就會多出幾點，量出誤差補回去
function place(w, want) {
  const ask = { ...want };
  for (let i = 0; i < 4; i++) {
    w.setBounds(ask);
    const got = w.getBounds();
    if (["x", "y", "width", "height"].every((k) => got[k] === want[k])) return;
    for (const k in ask) ask[k] += want[k] - got[k];
  }
}

// 換成透明／不透明的視窗：位置、置頂、全螢幕和計時都接過去
function setGlass(value, resume) {
  if (!win || win.isDestroyed() || value === glass) return;
  const old = win, full = isFull(), top = old.isAlwaysOnTop(), bounds = filled || old.getNormalBounds();
  glass = value;
  filled = null;
  try { fs.writeFileSync(memo(), JSON.stringify({ glass })); } catch (e) { /* 記不住就下次再換 */ }
  const next = createWindow(resume, bounds);
  place(next, bounds);
  if (top) setAlwaysOnTop(true);
  next.once("show", () => {
    place(next, bounds);                     // 兩個螢幕縮放比例不同時，顯示的那一刻大小會再變一次
    if (full) setFull(true);
    if (value) dissolve(old); else if (!old.isDestroyed()) old.destroy();
  });
}

// 換成透明視窗時，舊的黑底慢慢化開，露出後面的桌布
function dissolve(old) {
  const from = Date.now();
  const timer = setInterval(() => {
    if (old.isDestroyed()) { clearInterval(timer); return; }
    const t = (Date.now() - from) / 320;
    if (t >= 1) { clearInterval(timer); old.destroy(); return; }
    old.setOpacity(1 - t * t * (3 - 2 * t));
  }, 16);
}

/* 透明場景要看得到桌布，所以把同一個螢幕上的其他視窗縮到工作列，離開時再打開。
   另一個螢幕不動。用 Windows 內建的 PowerShell 和輔助功能介面，不需要裝套件；失敗就算了，不影響計時 */
const HEAD = "$ErrorActionPreference='SilentlyContinue'; Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms; $A=[Windows.Automation.AutomationElement]; $P=[Windows.Automation.WindowPattern]::Pattern; ";
function stowScript(handle, pid) {
  return HEAD + "$at={param($h) [Windows.Forms.Screen]::FromHandle([IntPtr][long]$h).DeviceName}; $mine=& $at " + handle + "; " +
    "foreach($k in $A::RootElement.FindAll('Children',[Windows.Automation.Condition]::TrueCondition)){ $c=$k.Current; $w=$null; " +
    "if($c.ProcessId -eq " + pid + " -or $c.IsOffscreen -or -not $k.TryGetCurrentPattern($P,[ref]$w)){continue}; $s=$w.Current; $v=[string]$s.WindowVisualState; $h=$c.NativeWindowHandle; " +
    "if(-not $s.CanMinimize -or $v -eq 'Minimized' -or (& $at $h) -ne $mine){continue}; $w.SetWindowVisualState('Minimized'); \"${h}:$v\" }";
}
function unstowScript(list) {
  return HEAD + "foreach($q in " + list.map((x) => "'" + x + "'").join(",") + "){ $h,$v=$q.Split(':'); $w=$A::FromHandle([IntPtr][long]$h).GetCurrentPattern($P); " +
    "if($w.Current.WindowVisualState -eq 'Minimized'){ $w.SetWindowVisualState($v) } }";
}
const shell = (code) => ["-NoProfile", "-NonInteractive", "-Command", code];
function run(code) {
  return new Promise((done) => execFile("powershell.exe", shell(code), { windowsHide: true, timeout: 10000 }, (e, out) => done(String(out || ""))));
}
function setTidy(value) {
  if (process.platform !== "win32" || value === tidy) return;
  tidy = value;
  chores = chores.then(async () => {
    if (!win || win.isDestroyed()) return;
    if (tidy && !stowed.length) {
      const h = win.getNativeWindowHandle(), id = h.length === 8 ? h.readBigUInt64LE(0) : h.readUInt32LE(0);
      stowed = (await run(stowScript(id, process.pid))).split(/\s+/).filter((x) => /^\d+:(Normal|Maximized)$/.test(x));
    } else if (!tidy && stowed.length) {
      const back = stowed.reverse();           // 從最底下的開始打開，前後順序才跟原本一樣
      stowed = [];
      await run(unstowScript(back));
      if (win && !win.isDestroyed()) { win.moveTop(); win.focus(); }
    }
  }).catch(() => {});
}
// 程式要關了：視窗已經看不到，花不到一秒把別人的視窗還原完再結束
function unstowOnQuit() {
  if (!stowed.length) return;
  try { execFileSync("powershell.exe", shell(unstowScript(stowed.reverse())), { windowsHide: true, timeout: 6000, stdio: "ignore" }); } catch (e) { /* 使用者自己從工作列打開 */ }
  stowed = [];
}

// 透明視窗不用系統全螢幕：那會讓動態桌布以為有遊戲在跑而暫停。改成鋪滿螢幕，四邊各讓 2 點
function isFull() {
  return !!win && !win.isDestroyed() && (glass ? filled !== null : win.isFullScreen());
}
function setFull(value) {
  if (!glass) { win.setFullScreen(value); return; }
  if (value === (filled !== null)) return;
  if (value) {
    filled = win.getBounds();
    const d = screen.getDisplayMatching(filled).bounds;
    place(win, { x: d.x + 2, y: d.y + 2, width: d.width - 4, height: d.height - 4 });
  } else {
    const back = filled;
    filled = null;
    place(win, back);
  }
  send("fullscreen-changed", value);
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

ipcMain.handle("fullscreen:get", () => isFull());

ipcMain.handle("fullscreen:toggle", () => {
  if (!win || win.isDestroyed()) return false;
  const next = !isFull();
  setFull(next);
  return next;
});

ipcMain.handle("timer:set", (_event, running, endAt) => {
  if (running === true && !Number.isFinite(endAt)) return;
  setTimer(running === true, endAt);
});

ipcMain.handle("window:glass", (_event, value, r) => {
  setGlass(value === true, r && typeof r === "object"
    ? { running: r.running === true, endAt: Number(r.endAt) || 0, hidden: r.hidden === true, panel: r.panel === true }
    : null);
});

ipcMain.handle("window:tidy", (_event, value) => { setTidy(value === true); });

ipcMain.handle("shortcuts:issues", () => shortcutIssues);

ipcMain.handle("window:action", (_event, name) => {
  if (!win || win.isDestroyed()) return;
  if (name === "minimize") win.minimize();
  else if (name === "maximize" && glass) setFull(!isFull());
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
  glass = readGlass();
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
  unstowOnQuit();
  globalShortcut.unregisterAll();
});
