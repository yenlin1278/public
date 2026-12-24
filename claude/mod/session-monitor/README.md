# session-monitor

Claude Code 的 mod：用一個面板列出這台電腦上所有正在進行的 Claude Code session、它們目前的狀態，以及各自還在跑的背景程序（背景 shell、子 agent）；開著 Remote Control 時，也列出雲端和其他電腦上的 session。

## 功能

- **所有 session 一覽**：最上面一句話說有幾個 session 等你回應、幾個未讀，清單依狀態分成「等你回應」「額度用完」「未讀」「執行中」「沒有回應」「閒置」六組，閒置的亮綠燈，沒有回應的顯示得淡一點；隱藏清單裡的 session 不管什麼狀態，都顯示成淡灰色。每個 session 用它的名稱（桌面版 app 側邊欄上的那個）列出，還沒有名稱的用你送出的第一句話；下面一行是資料夾，右邊是這個狀態最需要知道的一件事：在等什麼（例如等你核准權限）、這一輪已經跑了多久，或什麼時候完成（例如「12/07 17:09 完成」）。超過 30 秒沒回報的歸到「沒有回應」，排在閒置前面，卡住的 session 比較容易看到。
- **未讀**：session 跑完一輪後會標成「未讀」，排在「等你回應」那組下面。但只要它還有背景程序在跑（不管這一輪是回覆你的訊息，還是背景程序的通知觸發的，例如 monitor 回報一個分很多階段的程序跑完了其中一段），就先維持「執行中」，等背景程序都結束才標成未讀，避免整件事還沒做完就跳藍燈。背景結束時，如果你在那之後還沒回去送過訊息，它就會跳未讀，不會漏掉。Discord 通知也照這個規則。按那一列的「已讀」按鈕，或回到那個 session 送出訊息，它就移到「閒置」。已讀紀錄所有 session 共用，在哪個面板按都一樣。
- **額度用完**：一輪因為帳號額度用完而停下來的 session 會亮紅燈，排在「額度用完」那組，第二行寫什麼時候恢復（例如 12/07 21:00 恢復）。額度是整個帳號共用的，所以面板最上面也會用紅字寫「額度用完，12/07 21:00 恢復」。時間到了它會變成「未讀」，寫著「額度已恢復」，提醒你回去繼續；在那之前你又送出訊息、它開始跑新的一輪，紅燈就會消失。判斷方式是：這一輪因為 API 錯誤結束，而且帳號有某個額度用到 100%；或是引擎回報這一輪因為 rate limit 失敗（這種情況不一定知道恢復時間）。
- **額度**：完整面板最下面、所有 session 之後，固定有一個「額度」區塊，底下分兩部分：「Agent」列出 Claude 和 agy 的用量，「算力」列出 Colab 的運算單元（見下一項）；標題列右側寫上次更新的時間（例如「上次更新: 12/09 13:30」，也就是 agy 和 Colab 上次一起讀到額度的時間），兩部分共用這一個時間。每列固定兩行，不管面板多寬都一樣：第一行是名稱，右邊是「已使用 X% · 週 Y%」；第二行是一條進度條，縮排在名稱下面，最右邊是週額度下次重置的時間（例如「12/13 14:26」，當地時間）。進度條是 5 小時額度用掉的比例。已經過了重置時間、還沒重新讀到下一次的，那一格留空。沒有面板時印出的文字摘要，每列後面也會加上「· 週重置 12/13 14:26」。agy 分成 Gemini 和 Claude 兩組，各一列（`agy usage` 寫的是「Claude and GPT models」，但 agy 已經沒有 GPT 模型，所以只寫 Claude）；`agy usage` 給的是剩下多少，這裡換算成用掉多少，跟 Claude 一致。Claude 的數字是每次回應時 Claude Code 本來就會拿到的，哪個 session 有新回應、而且數字變了，就由它寫進共用檔案，不另外呼叫任何東西。agy 的每 15 分鐘執行一次 `agy usage`；開著好幾個 session 也只有一個去跑，其他的直接讀它的結果。讀不到（例如沒裝 agy 或沒登入）會寫「讀不到額度」，5 分鐘後再試。已經過了重置時間的額度直接顯示 0%。在 Windows 上，`agy usage` 透過一個不開視窗的小啟動器執行，不會跳出終端機視窗（桌面版 app 的 Claude Code 本身沒有主控台，直接執行 agy 這種主控台程式，Windows 會幫它開一個視窗，閃一下才關）。這個啟動器第一次需要時用 Windows 內建的 C# 編譯器，從 mod 附的原始碼 `tools/quiet.cs` 編譯到 mod 的資料夾，編譯那一次編譯器本身會閃一下視窗，之後就不會；編不出來（例如沒有編譯器）就照原本的方式直接執行 agy。讀額度時也會關掉 agy 的自動更新（設 `AGY_CLI_DISABLE_AUTO_UPDATE=true`）：agy 每次執行時，只要距離上次檢查更新超過 15 分鐘，就會另外開一個背景更新程式，它自己開的主控台也會跳出視窗，不管 agy 是誰啟動的；讀額度只是查看，不需要順便檢查更新。你平常用 agy 時，它還是會照常自動更新。
- **Colab**：「額度」區塊裡，「Agent」下面還有一個「算力」部分，用一列「● Colab」顯示 Google Colab 帳號的運算單元（compute units）：「餘額 200.00」，有 runtime 在跑時再加上「執行中 N 台」。運算單元沒有「用掉幾 %」，所以這一列只有一行：名稱，右邊是數字，沒有進度條；面板再窄也是一行，空間不夠時縮短名稱，數字不換行。數字來自 [Colab CLI](https://github.com/googlecolab/google-colab-cli) 的 `colab usage`，跟 agy 共用同一個計時器：每 15 分鐘由其中一個 session 同時讀 agy 和 Colab，其他 session 直接用它的結果，所以「額度」標題列只有一個上次更新時間（agy 讀不到時，5 分鐘後兩個一起重讀）。Colab CLI 不支援 Windows，所以在 Windows 上是透過 WSL 的預設發行版執行（`wsl.exe --exec sh -c ...`，也走上面那個不開視窗的啟動器），要先在 WSL 裡裝好並登入過一次。執行時輸入是關閉的，登入過期時不會卡著等授權碼，而是顯示「需要重新登入 Colab」，下次讀 agy 時一起再試；讀過之後又讀不到，會顯示「讀不到 Colab 額度」。這台電腦上從來沒讀到過（沒裝 colab、沒有 WSL）就不顯示這個區塊，之後隔一小時以上、輪到讀 agy 時才一起再試一次：在 Windows 上每試一次都會啟動 WSL。
- **Skill**：「額度」區塊（「算力」）下面有一個「Skill」區塊，列出你的 skill 清單裡、這個 session 已經裝了的 skill，照清單的順序排，只寫名稱，標題右邊寫裝了幾個。清單是一份 Markdown 檔，預設讀 [`skill_list.md`](https://github.com/yenlin1278/public/blob/main/skill_list.md)，表格的第一欄是 skill 名稱，分類標題不會顯示。清單裡還沒裝的不列；已經裝了、但清單裡沒有的不列；Claude Code 內建的和 claude.ai 附的（例如 docx、pdf）也不列。名稱比對不分大小寫，也不管結尾有沒有 `-skill`（清單寫 `ui-ux-pro-max-skill`，裝的叫 `ui-ux-pro-max`，算同一個）；清單寫的是 plugin 名稱（例如 `superpowers`）時，裝了那個 plugin 就算。清單每 15 分鐘由其中一個 session 去讀一次，其他 session 直接用它的結果；裝了哪些則每分鐘問一次 Claude Code，不呼叫模型。讀不到清單時沿用上次讀到的，從來沒讀到過會寫「讀不到 skill 清單」，2 分鐘後再試。要換一份清單，或不要這個區塊，見下面的「Skill 清單」。
- **雲端與其他電腦**：在這台電腦的 session 下面、額度上面，另有一組「雲端與其他電腦」，列出你在雲端（Claude Code 網頁版）的 session，以及其他電腦上開著 Remote Control 的 session。每列是名稱，下一行寫在哪裡跑（「雲端」或「Remote Control」），右邊是狀態（等你回應、執行中、閒置、離線）；執行中的寫已經跑了多久，看到它從執行中變成閒置的寫什麼時候完成（例如「12/13 15:20 完成」），時間都從面板看到變化的那一刻算起，最多差 30 秒。等你回應的也算進最上面那句「N 個等你回應」。除了等你回應和執行中的，其他的（閒置、離線）右邊也有「隱藏」按鈕：隱藏後移到「已隱藏」清單，在那裡按「放回清單」放回來；面板看到它又開始跑或等你回應，就自動回到清單，只是在離線和閒置之間切換（例如那台電腦關機或開機）則繼續隱藏；ListAgents 偶爾會有一次漏列，所以沒列出時隱藏紀錄先留著，超過一天都沒再出現才清掉。這些 session 沒有跑這個 mod，所以資料比本機的少：沒有資料夾和背景程序，不能標已讀，Discord 通知也不包含它們。資料來自 Claude Code 的 ListAgents 工具，它只有在**開著 Remote Control 的 session** 裡才列得出雲端和其他電腦的 session，所以至少要有一個本機 session 開著 Remote Control：在 app 裡打開那個 session 的 Remote Control 開關，或在設定裡打開「Connect new sessions to Remote Control」，讓之後開的 session 自動連上。每 30 秒由其中一個 session 去列一次，其他 session 直接讀它的結果；沒開 Remote Control 的 session 列不到，就讓給開著的去列，2 分鐘後才再試。沒有任何 session 開著 Remote Control 時，這一組只寫「要有一個開著 Remote Control 的 session 才看得到」；超過 2 分鐘沒人更新的清單不顯示。本機開著 Remote Control 的 session 也會出現在 ListAgents 裡，名稱跟本機清單裡某個 session 一樣、或叫「Chat on 這台電腦的名稱」的會略過，不會列兩次。
- **背景程序**：每個 session 底下用樹狀縮排列出它還在跑的背景 shell（用 `run_in_background` 或 Ctrl+B 丟到背景的指令）、monitor、workflow 和子 agent，以及各自跑了多久。結束的會自動從清單拿掉。這一輪已經結束、但背景程序還在跑的 session 也算「執行中」，亮橘燈，第二行寫「背景執行中」；「閒置」只用在完全沒在做事的 session。發布 Artifact 後 App 自動開的留言監看（`live updates for artifact …`）會跟著 session 一直存在，不是在做事，所以不列出來，也不算背景程序。
- **只留進行中的**：session 關閉後，下一次更新就會從清單移除；異常中斷、超過 2 分鐘沒回報的也會移除。
- **手動隱藏**：只有閒置的 session 右邊有「隱藏」按鈕；等你回應、額度用完、未讀、執行中的都還需要你注意，不能隱藏（未讀的按「已讀」變成閒置後就能隱藏），沒有回應的超過 2 分鐘會自己移除。上方的「已隱藏 (N)」打開隱藏清單（這個按鈕一直都在，跟「重新整理」固定排在最上面那句話的下一行，沒有隱藏的時候顯示 0），只是看，不會把它們放回來；要放回哪一個，就在清單裡按它的「放回清單」，再按「返回」回到主清單。被隱藏的 session 之後又開始跑（例如你回去傳訊息給它），會自動回到主清單。雲端與其他電腦的 session 也能隱藏，離線的也可以（見「雲端與其他電腦」那一項）。隱藏清單所有 session 共用。
- **Discord 通知**：每個 session 在需要你的時候，自己送一則訊息到你的 Discord webhook：一輪做完（✅ Claude 任務完成）、開始等你回應（⏸️ Claude 正在等你回應，括號寫在等什麼）、用量額度用完（⛔ Claude 用量額度用完，寫什麼時候恢復）。一輪做完時如果還有背景程序在跑（不管這一輪是回你的訊息，還是背景程序的通知觸發的），就先不發，等背景程序全部結束、Claude 回報結果的那一輪也做完才發一則 ✅（背景結束後 30 秒都沒有新的一輪就直接發），中間跑完的幾輪合成這一則；因為額度用完而停下的那一輪只發額度那則。每個 session 只報自己的事，所以同一件事不會收到兩則。面板上的「Discord 通知」按鈕可以隨時開關。設定方式見下面的「Discord 通知」。
- **不耗 token**：不呼叫模型、不改系統提示、不往對話寫東西；`/session-monitor` 印出的那行也只給你看，不會送給模型。

## 使用

- 在桌面版 app 開新 session 時，面板會自動以小 widget 出現，顯示有幾個 session 等你回應、幾個未讀，以及排第一個的 session 名稱。
- 在輸入框打 `/session-monitor` 會打開完整面板（有按鈕）。在沒有面板的介面上，會改成印出一段文字摘要。
- 面板每 5 秒更新一次；狀態改變、背景程序開始或結束時會馬上更新。按「重新整理」可以立即更新。「重新整理」按鈕前面的圓環是到下次更新的倒數，每秒變細一級（🞉 🞈 🞇 🞆 🞅），倒數完就更新；中間有任何更新，都會回到最粗的 🞉 重新倒數。五個圓環都由同一個字型畫，所以按鈕大小不會跟著變；原本的圓餅（● ◕ ◑ ◔ ○）在桌面版 app 裡，● ○ 跟 ◕ ◑ ◔ 用的是不同字型，按鈕會每秒變大變小。終端機每個符號固定佔一格，所以還是用圓餅。
- 切換到別的 session 時，面板不會因為切換而更新，顯示的是那個 session 最近一次更新的狀態，最多是 5 秒前。
- 更新全部在本機進行：讀寫同一台電腦上的一個共用檔案，以及 Claude Code 程式裡現成的狀態，不呼叫 API、不耗 token 或用量額度。例外是 agy 和 Colab 的額度：每 15 分鐘各執行一次 `agy usage` 和 `colab usage`，由它們自己去各自的伺服器查，不耗 Claude 的 token 或額度。另一個例外是雲端與其他電腦的 session：開著 Remote Control 時，ListAgents 每 30 秒向 Anthropic 的伺服器查一次你的 session 清單，同樣不經過模型，不耗 token 或額度。還有 skill 清單：每 15 分鐘從它的網址（預設在 GitHub）下載一次。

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

面板上方的「● Discord 通知」按鈕可以隨時暫停通知：綠點是開，按了變成紅點（關），再按一次恢復。這個開關所有 session 共用，在哪個面板按都一樣；關掉期間發生的事，重新打開後不會補發。

要完全關掉通知、連按鈕也不顯示，把 mod 的「Discord 通知」選項（`discordNotify`）設成關：終端機版在 `/config` 的 plugin 選項裡，或在 `~/.claude/settings.json` 加上：

```json
{
  "pluginConfigs": {
    "session-monitor": { "options": { "discordNotify": false } }
  }
}
```

好幾台電腦發到同一個 webhook 時，可以用「Discord 通知的電腦標籤」選項（`discordLabel`）替每台電腦取個名字。設了之後，每則通知的開頭表情符號後面會加上 `[標籤]`，例如「✅ [電腦B] Claude 任務完成：…」，發送者名稱也會變成「Claude Code (電腦B)」。標籤最多 40 個字，空白就不標。Discord 不接受含有「discord」或「clyde」的發送者名稱，所以標籤裡有這兩個字的話，只標在訊息裡，發送者名稱不變。在每台電腦的 `~/.claude/settings.json` 各自設定：

```json
{
  "pluginConfigs": {
    "session-monitor": { "options": { "discordLabel": "電腦B" } }
  }
}
```

session 開始之前發生的事不會補發；已經開著的 session 要重新載入 mod（`/reload-plugins` 或重開）才會開始發通知。

## Skill 清單

「Skill」區塊讀哪一份清單，由「Skill 清單的網址」選項（`skillList`）決定，可以是任何公開的 https 網址，GitHub 的檔案頁面也可以。在 `~/.claude/settings.json` 設定，留空白（`""`）就不顯示這個區塊：

```json
{
  "pluginConfigs": {
    "session-monitor": { "options": { "skillList": "https://github.com/<你的帳號>/<repo>/blob/main/skill_list.md" } }
  }
}
```

## 運作方式

每個 session 把自己的一筆紀錄（狀態、資料夾、標題、背景程序）寫進 `$.store`，也就是同一台電腦上所有 session 共用的儲存區，每 5 秒刷新一次。倒數用一個每秒跳一次的計時器，數到第 5 下就刷新；只有完整面板跟著每秒重畫，桌面版的小 widget 不會。面板把所有紀錄讀出來畫成清單，所以在任何一個 session 都能看到全部。

背景 shell 的追蹤來源：

- Bash / PowerShell 指令丟到背景時，回傳結果裡的 `backgroundTaskId`。
- 背景工作結束時的完成通知（`<task-id>`），以及 `TaskStop`。
- 每輪對話結束時，引擎提供的「還在跑的背景工作」清單，用來補上漏接的通知。

子 agent 直接來自 `$.agent.list()`。

雲端和其他電腦的 session 來自 `$.tool.call({ tool: 'ListAgents' })`：跟 agy 的額度一樣，第一個發現到期的 session 先在共用儲存區登記，由它去呼叫，結果寫回共用儲存區給其他 session 讀。結果裡有分好欄位的列就用列，沒有就讀文字清單的每一行；只留類型是 cloud 或 Remote Control 的，子 agent、teammate 和這台電腦上的其他 session 本來就在共用儲存區裡，不重複列。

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
| `hooks/remote.ts` | 雲端與其他電腦的 session：呼叫 ListAgents、讀出結果、決定由哪個 session 去列 |
| `hooks/skills.ts` | Skill 區塊：讀 skill 清單，挑出已經安裝的 |
| `hooks/quota.ts` | 額度和 Colab 區塊：Claude 的額度、執行 `agy usage` 讀 agy 的額度、執行 `colab usage` 讀 Colab 的運算單元 |
| `tools/quiet.cs` | Windows 上不開視窗執行 agy 和 colab 的小啟動器原始碼，第一次需要時編譯 |
| `types/index.d.ts` | 資料型別和 `$.state` 的型別合約 |
| `tests/session-monitor.test.tsx` | 測試 |

## 開發

在這個資料夾裡：

```powershell
claude plugin validate .
```

```powershell
claude plugin test .
```

mod 的 API 還在 early access，Claude Code 更新後介面可能會變。
