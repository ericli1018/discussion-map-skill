# live-sync.md — 產生主題 HTML 的硬性規格

這個檔案是給「產生 `docs/discussions/<slug>/index.html` 的 agent」看的。所有項目都是硬性要求，不是建議。

## 1. 自動同步（取代 Submit 按鈕）

- map 頁**不放 Submit 按鈕**；任何 tree 變更（雙擊／右鍵改名、新增／刪除節點、顏色、最愛）後 debounce 約 400ms POST：
  `POST http://127.0.0.1:<port>/m/<slug>/submit?t=<token>`
  body 為第 2 節的 envelope（`data` 放目前 tree 的 snapshot）。
- 連續編輯只送最後一次；若上一次請求還在進行中又有新編輯，等它完成後再送（`syncAgain` 佇列）。送出時用 `JSON.parse(JSON.stringify(tree))` 複製 snapshot。
- 同步尚未完成時（含 debounce 等待中）不要讓 SSE `event: update` 覆蓋本地 tree，避免自己的編輯被舊資料刷掉；完成後再接受 server 推送。
- 關閉／重新載入分頁時用 `pagehide` + `fetch(..., { keepalive: true })` 立刻送出 pending tree（keepalive body 約 64 KB 上限）。
- 失敗時同一段錯誤只 toast 一次，保留本地 tree，並用 backoff 重試（SSE `open`／`online` 也觸發重試）；成功才清除 dirty，重試期間 SSE 仍不可永久被忽略。
- 不需要 submit helper 或 Submit 按鈕；server 的 `/submit` 路由保留給 map 自動同步與相容呼叫。
- 對話面板的送出按鈕改 POST `http://127.0.0.1:<port>/m/<slug>/message?t=<token>`，body `{text, nodeId, label}`。
- flow／arch viewer 的編輯用 POST `/view` 自動存（見 `views.md`）；roadmap／ERD viewer 唯讀。

## 2. 資料與自動同步

- `data.json` 的 `tree`（`{id, label, note?, color?, favorite?, entity?, children?}`）是唯一內容來源。節點可選 `entity` 引用 `entities.json`（透過 `GET /m/<slug>/entities.json` 與 SSE `event: entities` 取得），label/note/color 以 entity 為準（共用身分）；沒有 `entity` 就用節點本地欄位。
- 自動同步 envelope：
  ```js
  {
    skill: 'discussion-map',
    kind: 'discussion-map-tree',
    data: <tree snapshot>,
    version: 1,
  }
  ```
- 節點 `id` 唯一；不要送不明欄位（`children` 每項同結構）。

## 3. SSE

- `const es = new EventSource('/m/<slug>/events');`
- `event: update` → `JSON.parse(e.data)` 得到 `{title, updatedAt, tree}`：用新 `tree` 重繪地圖；**保留使用者已手動拖曳的座標**，新節點走預設 layout。
- `event: chat` → `JSON.parse(e.data)` 得到 `{messages: [{id, role, text, nodeId?, label?, ts}]}`：更新對話面板。
- `event: entities` → `JSON.parse(e.data)` 得到 `{entities: {...}}`：更新各節點顯示的共用 label/note/color；`event: links` → `{links: [...]}`：更新跨視圖連結標記。
- 連線斷掉時 EventSource 會自動重連；`onerror` 可在標頭顯示連線狀態（文字，不用 innerHTML）。

## 4. 浮動可拖拉對話面板

- `position: fixed` 的浮動視窗（不是側欄），預設靠右下角，不遮住根節點。
- 標題列是拖曳把手：用 pointer events（`pointerdown` + `setPointerCapture`，`pointermove`、`pointerup`），支援滑鼠與觸控；拖曳範圍限制在視窗內（不拖出畫面）。
- 可收合／展開（按鈕），收合後只剩標頭／小條，不擋畫布操作。
- 訊息列表：role `user` 與 `claude` 用不同樣式區分；文字一律 `textContent`；新訊息自動捲到底。
- 有輸入框與送出按鈕；送出後清空輸入框；POST `/m/<slug>/message?t=<token>`，body `{text, nodeId, label}`（current selection 的 `nodeId`/`label`，沒有選取時為 `null`）。
- 位置存 `localStorage['discussion-map:<slug>:panel']`，JSON `{x, y, collapsed}`；頁面載入時還原；localStorage 只當重載守衛，資料來源仍是 `chat.json`。

## 5. 點選節點（只進對話面板，不通知 Claude）

- 點一個節點時只更新前端狀態：
  - 對話面板立即顯示「正在討論：<label>」chip（標題列或輸入框上方）。
  - 記住 `selectedNodeId` / `selectedLabel`，下一次送訊息時附帶 `nodeId`/`label`。
- **絕對不可以**在點選時 POST、寫 `events.log`、觸發自動同步、或做任何會通知 Claude session 的動作（地圖編輯本身的自動同步是另一回事）。
- 點空白處可清除選取；重新載入頁面後選取為空（不持久化）。
- **未選取節點也可送出**：送出按鈕不 disabled；未選取節點時輸入框 placeholder 提示可「直接發問，或先點節點帶入上下文」（localized）；選取後切回一般 placeholder。
- **空聊天提示**：沒有訊息時顯示引導文字；有選取節點時改成「正在討論「<label>」。輸入訊息送給 Claude…」，清除選取時恢復一般提示——文字只在前端切換，不寫事件。
- **新增節點取消要回滾**：新增子／兄弟節點後若改名 prompt 取消（或空白送出），必須把剛加入的節點從 tree 與座標表移除並重繪，不能留下預設名稱的新節點。
- **回首頁**：topbar 左上角放一個上一頁 icon button（`<a href="/">` + 返回箭頭 SVG），localized `aria-label`/`title`；`<a>` 要明確設 `color: var(--ink)`、border/background 與其他 icon button 一致（否則瀏覽器預設連結藍色會蓋掉）。
- **操作方法說明**：topbar 不放常駐說明文字；放一個問號 icon button，點擊切換顯示／隱藏操作方法 popover（列表列出平移縮放、改名、右鍵選單、鍵盤快速鍵、點選節點不通知、面板操作、自動同步；全部 localized）；點外面或 Escape 關閉；popover 用 `hidden` 且 CSS 要確保 `[hidden] { display:none }`；popover 底部放版權宣告（`discussion-map skill · MIT License · © 2026 ericli1018 · Editor patterns adapted from agent-html-skills (MIT, © 2026 f-labs-io)`，localized）。
- **主題切換（日／夜／自動）**：topbar 放**一個** icon button 循環切換 `auto → light → dark`，同一個按鈕依模式顯示不同 icon（半圓／太陽／月亮，用 CSS 依 `html[data-theme-mode]` 切換）；`auto` 跟隨 `prefers-color-scheme`（監聽 `change` 事件）；狀態存 `localStorage['discussion-map:theme']`（全站共用，與首頁同步）；預設 `auto`；`aria-label`/`title` localized。深色配色用 CSS variables 覆寫（`html[data-theme="dark"] { ... }`），不是只換背景。
- **右鍵「流程圖…／加入架構圖」**：mind map 節點右鍵選單的「Flowchart…」開啟 flow picker：列出 `flow.json` 的 `flows` 與「＋ New flow…」（新 flow 的 `anchor` 指向該 mind node，節點用同 id／entity）；選既有 flow 就把節點加入該 flow。POST `/m/<slug>/view?t=<token>`，成功 toast，重複加入提示已在該流程。右鍵「Add to Architecture」則把節點以同 id／entity 加入 `arch.json`（沒有檔就建立）。topbar 第二行固定顯示 Map／Flow／Arch／Roadmap／ERD／Trace 頁籤。
- **顯示子標按鈕**：topbar 放一個 icon button（只有 SVG icon，localized `aria-label`/`title`，`aria-pressed` 表示開關狀態），切換顯示節點 `note` 作為子標（節點標籤下方 12px 小字，最多 2 行截斷）；預設隱藏，狀態存 `localStorage['discussion-map:<slug>:subs']`；切換後重算連線位置（`renderLinks()`）。
- **自動排列按鈕**：topbar 放一個「自動排列」icon button（只有 SVG icon + localized `aria-label`/`title`，圖示與 flow/arch viewer 相同：三個圓角方塊的 grid），不顯示文字；點擊後清除使用者拖曳座標、重跑樹狀 layout、重繪並自動縮放／置中填滿畫布。
- **多語系**：介面支援英文／繁中／簡中／日文，依 `navigator.language`（與 `navigator.languages`）自動選擇：`zh-Hant`/`zh-TW`/`zh-HK`/`zh-MO` → 繁中；`zh`/`zh-CN`/`zh-SG`/`zh-Hans` → 簡中；`ja*` → 日文；其餘 → 英文（預設）。所有介面字串（提示、按鈕 aria、聊天面板、選單、空狀態、狀態列、toast、錯誤訊息）都要翻譯；`document.documentElement.lang` 與日期 `toLocaleString(locale)` 跟著 locale；自動同步失敗的 toast 用 localized `syncFailed` 字串。

## 6. 安全與相容

- 文字一律用 `textContent` + `createElement`；不要把變數拼進 `innerHTML`。
- 不嵌任何憑證／密碼；頁面離線自包含（CSS、JS inline）。
- **隱藏元素**：任何用 `hidden` 屬性的浮動元素（右鍵選單、面板）若 CSS 設了 `display`（例如 `.menu { display:flex }`），作者樣式會蓋過 `hidden`——必須加 `.menu[hidden] { display: none; }`（或全域 `[hidden] { display: none !important; }`），否則選單一開頁就留在畫面上。
- **節點寬度**：`position: absolute` 的節點若只寫 `max-width` 沒有固定寬度，shrink-to-fit 可能算成 0 而讓文字逐字變成直列——要寫 `width: max-content; max-width: 270px;`（root 節點可放寬到 360px）。
- HTML shell：`<!doctype html>`、`<html lang="zh-Hant">`、`<meta charset="utf-8">`、`<meta name="viewport" content="width=device-width, initial-scale=1">`、`<title>`；`<script>`、`<style>` 放在 head 基本標籤之後。
- 編輯器外觀與互動（拖曳節點、新增節點、雙擊改名、縮放、右鍵動作）依 `html-skills:html-mind-map` 的規範；不要呼叫該 plugin 的 `html-skills-listen` 或使用它的 submit URL，自動同步一律走本檔第 1 節。
