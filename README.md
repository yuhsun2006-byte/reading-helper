# 靜閱

安靜的沉浸式閱讀倒數計時器，在電腦前讀書時計時用。

設計標準只有一條：**畫面安靜，讓你不會一直想看**。

## 畫面

- **介面風格**：Retro（預設）、水晶、Windows、Mac，字形跟著風格一起換。
- **場景**：星空、雪、雨、雨窗、實拍雪、實拍雨、純黑。前三個是程式畫的極簡場景：全黑，只留主體。
- **透明**：直接看到桌面的動態桌布。開始計時後介面全部隱去，動滑鼠才出現；時間到會自己出現。全螢幕時四邊各讓 2 點，避免 Wallpaper Engine 之類的程式以為有遊戲在跑而暫停。
- **流星**：預設 3 到 5 分鐘一顆，只走畫面外圍，不穿過時鐘；可以關掉，或只在暫停時出現。
- 其他可調的：場景動態強度、時鐘亮度、開始後時鐘自動變暗。
- **效能**：省電（每秒 24 張、低解析度）、標準（30 張，預設）、流暢（60 張）。
- 全螢幕時標題列和視窗按鈕全部收掉，按 F 或 Esc 離開。

滑鼠靜止 2.6 秒後，控制列會淡出，游標一併隱藏，讀書時畫面上只剩場景跟一個數字。滑鼠一動就回來。

## 計時

- 計時中不讓螢幕關閉或電腦自動睡眠；暫停或結束就放開。
- 計時中按到重設或換分鐘數，10 秒內可以按 Z 或「復原」，時間當作沒中斷過。
- 自訂過的分鐘數會留在控制列上（最多三個），按住或按右鍵可以移除。
- 關掉再開會接回上次的進度，停在暫停。關著的時間不算。
- 重複開啟會叫出原本的視窗。

## 執行

需要 Node.js。

```bash
npm install
npm start
```

`index.html` 也可以直接用瀏覽器開啟。偵測不到 Electron API 時會自動降級：隱藏「置頂」和視窗按鈕，全螢幕改用 Fullscreen API，其餘功能一樣。

## 打包

```bash
npm run dist:win     # Windows portable exe
npm run dist:mac     # macOS dmg
npm run dist:linux   # Linux AppImage
```

> **Windows 注意**：electron-builder 解壓 `winCodeSign` 時需要建立符號連結的權限，沒開啟開發人員模式會失敗（`Cannot create symbolic link`）。解法是手動把該壓縮檔解到 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`，並排除用不到的 `darwin` 資料夾。

產出的執行檔沒有程式碼簽章，Windows SmartScreen 會顯示「不明的發行者」，需要按「其他資訊 → 仍要執行」。

## 快捷鍵

| 鍵 | 行為 |
|---|---|
| 空白 | 開始 / 暫停 |
| P | 偷看時間 |
| R | 重設 |
| Z | 復原剛才的重設 |
| H | 隱藏 / 顯示時鐘 |
| S | 場景開關（切到純黑） |
| T | 視窗置頂 |
| F | 全螢幕 |
| 1 / 2 / 3 | 25 / 45 / 60 分鐘 |
| Esc | 收起面板；沒有面板時離開全螢幕 |

空白鍵是開始／暫停，偷看時間另外給 P。不把兩件事綁在同一個鍵——只想確認剩幾分鐘，結果順手把計時暫停了會很煩。

全域快捷鍵（程式在背景也能觸發）：

| 鍵 | 行為 |
|---|---|
| `Ctrl+Alt+Space` | 開始 / 暫停 |
| `Ctrl+Alt+H` | 隱藏 / 顯示時鐘 |
| `Ctrl+Alt+T` | 切換置頂 |

這幾組可能被其他常駐程式（輸入法居多）佔用。註冊失敗時照常啟動，畫面提醒一次，並在「快捷鍵」面板標出是哪一組。

## 實作重點

- **計時對絕對結束時間計算**：開始時記下 `endAt = Date.now() + remainingMs`，之後 `remainingMs = endAt - Date.now()`。每幀累減在切換視窗或電腦短暫休眠後會漂掉幾秒到幾分鐘。實測視窗隱藏 90 秒後零漂移。
- 秒數用 `Math.ceil`，避免還剩 0.4 秒就顯示 `00:00`；只在顯示的秒數改變時才動 DOM。
- 場景動畫用 delta time 驅動，不假設 60fps；`devicePixelRatio` 上限 2，視窗 resize 時重建場景而非拉伸。
- `prefers-reduced-motion: reduce` 時場景靜止，也不會有流星。
- 結束通知是 WebAudio 生成的 C–E–G 上行琶音（523.25 / 659.25 / 783.99 Hz），正弦波、指數衰減。不用嗶聲，不載入音檔——讀書中被嗶一聲會嚇到。
- 視窗被整個蓋住或縮到最小時停止繪圖；純黑場景畫完就停。背景計時器會被瀏覽器核心節流，所以結束時間另由主行程準時叫醒。
- 顯示卡驅動重置時重新載入畫面，計時照常接續；一分鐘內只試一次。
- 隱藏時鐘時底部保留一條極暗的進度線。全黑到沒有任何資訊，人反而會一直想按出來確認，等於更干擾。
- 設定存 localStorage，整段包 try/catch，存取失敗無聲降級。
- `contextIsolation: true`、`nodeIntegration: false`，渲染層只透過 preload 的 contextBridge 跟主行程溝通。
- 雨窗的底圖是實景照片；實拍雪、實拍雨是調成黑白、剪成無縫循環的影片，選到才載入，看不見就暫停。雨窗的水滴和水晶風格的數字、按鈕用 WebGL 即時折射後方畫面；不支援 WebGL2 的電腦會降級成靜態底圖和一般毛玻璃。
- Retro 的鉻金屬數字是預先算好的圖。其他文字用系統已安裝的字型，沒有內附。
- 執行期不連網，不引用任何 CDN 資源，離線完整運作。

## 結構

主要是四個檔案，`index.html` 自帶 CSS 與 JS，不拆檔、不用框架、不用打包器。

```
index.html     畫面、場景、風格、計時、快捷鍵
main.js        視窗、IPC、globalShortcut
preload.js     contextBridge
assets/        場景照片與數字素材（media.js）、實拍循環（film_*.js）
package.json   相依與 electron-builder 設定
build/         程式圖示
```

相依只有 `electron` 與 `electron-builder`。

## 素材來源

- 場景照片與棚燈反射：[Poly Haven](https://polyhaven.com)（CC0）——hansaplatz、studio_small_08，經過取景與調色。
- 實拍雪、實拍雨：Pexels [5485148](https://www.pexels.com/video/5485148/)、[36344044](https://www.pexels.com/video/36344044/)（Pexels License），經過剪輯並調成黑白。這兩支影片不適用本專案的 MIT 授權。
- 數字造型：Noto Serif TC、Nunito（SIL Open Font License）。

## 授權

MIT
