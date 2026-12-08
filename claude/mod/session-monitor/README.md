# session-monitor

Claude Code 的 mod：用一個面板列出這台電腦上所有正在進行的 Claude Code session、它們目前的狀態，以及各自還在跑的背景程序（背景 shell、子 agent）。

## 畫面

以下都是示意圖，session 名稱、資料夾和時間都是虛構的。

**完整面板**：在輸入框打 `/session-monitor` 打開。最上面一句話說有幾個 session 在等你，下一行是「重新整理」「已隱藏 (N)」「Discord 通知」三個按鈕。清單依狀態分組，每種狀態一個顏色：等你回應是黃色，第二行寫在等什麼；未讀是藍色，有「已讀」按鈕；執行中是橘色，底下用樹狀列出還在跑的背景程序；沒有回應的顯示得淡一點；閒置是綠色，有「隱藏」按鈕。

<img src="images/pane.png" width="510" alt="完整面板示意圖：依狀態分組的 session 清單">

**小 widget**：在桌面版 app 開新 session 時自動出現，只顯示最需要知道的事：有幾個 session 在等你，以及排第一個的是哪一個。

<img src="images/widget.png" width="370" alt="小 widget 示意圖">

**隱藏清單**：按「已隱藏 (N)」打開。被隱藏的 session 不管什麼狀態都顯示成淡灰色，右邊寫它目前的狀態；按「放回清單」把它放回主清單，按「返回」回到主清單。

<img src="images/hidden.png" width="510" alt="隱藏清單示意圖">

**Discord 通知**：session 需要你的時候，送一則訊息到你的 Discord 頻道。四種訊息分別是一輪做完、在等你回應、回完你的訊息但背景程序還在跑、用量額度用完。

<img src="images/discord.png" width="538" alt="Discord 通知示意圖">

## 功能

- **所有 session 一覽**：最上面一句話說有幾個 session 等你回應、幾個未讀，清單依狀態分成「等你回應」「額度用完」「未讀」「執行中」「沒有回應」「閒置」六組，閒置的亮綠燈，沒有回應的顯示得淡一點；隱藏清單裡的 session 不管什麼狀態，都顯示成淡灰色。每個 session 用它的名稱（桌面版 app 側邊欄上的那個）列出，還沒有名稱的用你送出的第一句話；下面一行是資料夾，右邊是這個狀態最需要知道的一件事：在等什麼（例如等你核准權限）、這一輪已經跑了多久，或什麼時候跑完（例如 12/07 17:09）。超過 30 秒沒回報的歸到「沒有回應」，排在閒置前面，卡住的 session 比較容易看到。
- **未讀**：session 跑完一輪後會標成「未讀」，排在「等你回應」那組下面。但如果這一輪不是你送訊息開始的，而是背景程序的通知觸發的（例如 monitor 回報一個分很多階段的程序跑完了其中一段），而且背景程序還沒全部結束，就先維持「執行中」，等背景程序都結束才標成未讀，避免整件事還沒做完就跳藍燈。回覆你訊息的那一輪不受影響，跑完就是未讀。按那一列的「已讀」按鈕，或回到那個 session 送出訊息，它就移到「閒置」。已讀紀錄所有 session 共用，在哪個面板按都一樣。
- **額度用完**：一輪因為帳號額度用完而停下來的 session 會亮紅燈，排在「額度用完」那組，第二行寫什麼時候恢復（例如 12/07 21:00 恢復）。額度是整個帳號共用的，所以面板最上面也會用紅字寫「額度用完，12/07 21:00 恢復」。時間到了它會變成「未讀」，寫著「額度已恢復」，提醒你回去繼續；在那之前你又送出訊息、它開始跑新的一輪，紅燈就會消失。判斷方式是：這一輪因為 API 錯誤結束，而且帳號有某個額度用到 100%；或是引擎回報這一輪因為 rate limit 失敗（這種情況不一定知道恢復時間）。
- **背景程序**：每個 session 底下用樹狀縮排列出它還在跑的背景 shell（用 `run_in_background` 或 Ctrl+B 丟到背景的指令）、monitor、workflow 和子 agent，以及各自跑了多久。結束的會自動從清單拿掉。這一輪已經結束、但背景程序還在跑的 session 也算「執行中」，亮橘燈，第二行寫「背景執行中」；「閒置」只用在完全沒在做事的 session。發布 Artifact 後 App 自動開的留言監看（`live updates for artifact …`）會跟著 session 一直存在，不是在做事，所以不列出來，也不算背景程序。
- **只留進行中的**：session 關閉後，下一次更新就會從清單移除；異常中斷、超過 2 分鐘沒回報的也會移除。
- **手動隱藏**：只有閒置的 session 右邊有「隱藏」按鈕；等你回應、額度用完、未讀、執行中的都還需要你注意，不能隱藏（未讀的按「已讀」變成閒置後就能隱藏），沒有回應的超過 2 分鐘會自己移除。上方的「已隱藏 (N)」打開隱藏清單（這個按鈕一直都在，跟「重新整理」固定排在最上面那句話的下一行，沒有隱藏的時候顯示 0），只是看，不會把它們放回來；要放回哪一個，就在清單裡按它的「放回清單」，再按「返回」回到主清單。被隱藏的 session 之後又開始跑（例如你回去傳訊息給它），會自動回到主清單。隱藏清單所有 session 共用。
- **Discord 通知**：每個 session 在需要你的時候，自己送一則訊息到你的 Discord webhook：一輪做完（✅ Claude 任務完成）、回完你的訊息但背景程序還在跑（⏳ Claude 回覆完成，背景還在跑，括號寫還有幾個背景程序）、開始等你回應（⏸️ Claude 正在等你回應，括號寫在等什麼）、用量額度用完（⛔ Claude 用量額度用完，寫什麼時候恢復）。回你訊息的那一輪，背景程序都結束了就發 ✅，還有在跑的就先發 ⏳；背景程序的通知觸發的那一輪，背景程序還沒全部結束就不發，等最後一個結束後的那一輪做完才發 ✅；因為額度用完而停下的那一輪只發額度那則。每個 session 只報自己的事，所以同一件事不會收到兩則。面板上的「Discord 通知」按鈕可以隨時開關。設定方式見下面的「Discord 通知」。
- **不耗 token**：不呼叫模型、不改系統提示、不往對話寫東西；`/session-monitor` 印出的那行也只給你看，不會送給模型。

## 使用

- 在桌面版 app 開新 session 時，面板會自動以小 widget 出現，顯示有幾個 session 等你回應、幾個未讀，以及排第一個的 session 名稱。
- 在輸入框打 `/session-monitor` 會打開完整面板（有按鈕）。在沒有面板的介面上，會改成印出一段文字摘要。
- 面板每 5 秒更新一次；狀態改變、背景程序開始或結束時會馬上更新。按「重新整理」可以立即更新。「重新整理」按鈕前面的圓圈是到下次更新的倒數，每秒少四分之一（● ◕ ◑ ◔ ○），倒數完就更新；中間有任何更新，都會回到 ● 重新倒數。
- 切換到別的 session 時，面板不會因為切換而更新，顯示的是那個 session 最近一次更新的狀態，最多是 5 秒前。
- 更新全部在本機進行：讀寫同一台電腦上的一個共用檔案，以及 Claude Code 程式裡現成的狀態，不呼叫 API、不耗 token 或用量額度。

## 安裝

只有載入了這個 mod 的 session 會出現在清單上，所以要讓每個 session 都載入它：

1. 把這個資料夾放到電腦上，例如 clone 整個 repo。
2. 在 `~/.claude/settings.json` 的 `env` 加上 `CLAUDE_CODE_PLUGIN_DIRS`，值是這個資料夾的絕對路徑：

   ```json
   {
     "env": {
       "CLAUDE_CODE_PLUGIN_DIRS": "C:\\path\\to\\public\\claude\\mod\\session-monitor"
     }
   }
   ```

   已經有其他資料夾時，用分號（Windows）或冒號（macOS、Linux）隔開。
3. 重開 Claude Code 的 session。已經開著的 session 不會自動載入。

只想在單一 session 試用的話，用 `claude --plugin-dir <這個資料夾>` 啟動。

## Discord 通知

1. 在 Discord 頻道的設定裡建立一個 webhook，複製它的網址。
2. 把網址存成 `~/.claude/discord_webhook.url`，檔案裡只放這一行網址（有設定 `CLAUDE_CONFIG_DIR` 的話，放在那個資料夾）。

每次要發通知時才讀這個檔案，所以換網址不用重開 session；沒有這個檔案就不發。網址不會寫進 mod 的程式碼。只有 `https://discord.com/api/webhooks/…`（或 `discordapp.com`）的網址會發，檔案裡是別的網址就不發。訊息不會 @ 任何人，就算 session 名稱裡有 `@everyone` 也一樣。

面板上方的「Discord 通知：開」按鈕可以隨時暫停通知：按了變成「Discord 通知：關」，再按一次恢復。這個開關所有 session 共用，在哪個面板按都一樣；關掉期間發生的事，重新打開後不會補發。

要完全關掉通知、連按鈕也不顯示，把 mod 的「Discord 通知」選項（`discordNotify`）設成關：終端機版在 `/config` 的 plugin 選項裡，或在 `~/.claude/settings.json` 加上：

```json
{
  "pluginConfigs": {
    "session-monitor": { "options": { "discordNotify": false } }
  }
}
```

session 開始之前發生的事不會補發；已經開著的 session 要重新載入 mod（`/reload-plugins` 或重開）才會開始發通知。

## 運作方式

每個 session 把自己的一筆紀錄（狀態、資料夾、標題、背景程序）寫進 `$.store`，也就是同一台電腦上所有 session 共用的儲存區，每 5 秒刷新一次。倒數用一個每秒跳一次的計時器，數到第 5 下就刷新；只有完整面板跟著每秒重畫，桌面版的小 widget 不會。面板把所有紀錄讀出來畫成清單，所以在任何一個 session 都能看到全部。

背景 shell 的追蹤來源：

- Bash / PowerShell 指令丟到背景時，回傳結果裡的 `backgroundTaskId`。
- 背景工作結束時的完成通知（`<task-id>`），以及 `TaskStop`。
- 每輪對話結束時，引擎提供的「還在跑的背景工作」清單，用來補上漏接的通知。

子 agent 直接來自 `$.agent.list()`。

每次寫入紀錄時，也拿這筆紀錄跟上一次比，看有沒有新的「做完」「等你回應」「額度用完」要發 Discord 通知；訊息在背景送出，不會拖慢面板更新。

## 檔案結構

| 檔案 | 內容 |
| :--- | :--- |
| `.claude-plugin/plugin.json` | mod 的 manifest |
| `hooks/hooks.json` | 指向 hooks 模組 |
| `hooks/register.tsx` | 入口：session 開始、結束、狀態變化，以及 `/session-monitor` 指令 |
| `hooks/state.ts` | 常數，以及 session 自己的 state 和它們的讀寫函式 |
| `hooks/heartbeat.ts` | 共用儲存區：寫入本 session 的紀錄、讀回所有紀錄、隱藏清單 |
| `hooks/tracking.ts` | 追蹤背景程序和你送出的訊息 |
| `hooks/limit.ts` | 偵測因為額度用完而停下來的那一輪，以及恢復時間 |
| `hooks/notify.ts` | 決定什麼時候發 Discord 通知，並送到 webhook |
| `hooks/title.ts` | 從 session 的對話紀錄檔尾端讀出 session 名稱 |
| `hooks/view.tsx` | 畫面板 |
| `hooks/util.ts` | 小工具函式 |
| `types/index.d.ts` | 資料型別和 `$.state` 的型別合約 |
| `tests/session-monitor.test.tsx` | 測試 |
| `images/` | README 裡的示意圖 |

## 開發

在這個資料夾裡：

```powershell
claude plugin validate .
```

```powershell
claude plugin test .
```

mod 的 API 還在 early access，Claude Code 更新後介面可能會變。
