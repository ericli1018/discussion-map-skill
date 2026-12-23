# views.md — 獨立視圖與共用 entity／links 規格

一個主題可以有多個**獨立視圖**，每個視圖有自己的資料檔與 HTML；跨視圖靠共用 entity 與 links 串接。所有視圖共用同一 topic token、chat.json、state/events.log。

## 檔案

| 視圖 | 資料 | 頁面 | 說明 |
|---|---|---|---|
| Mind map | `data.json`（`{title, updatedAt, tree}`） | `index.html`（`/m/<slug>/`） | 既有樹狀圖 |
| Flowchart | `flow.json` | `flow.html`（`/m/<slug>/flow.html`） | 流程／決策 |
| Architecture | `arch.json` | `arch.html`（`/m/<slug>/arch.html`） | 服務、資料、部署 |
| Roadmap | `roadmap.json` | `roadmap.html`（`/m/<slug>/roadmap.html`） | 時間軸／milestone |
| ERD | `erd.json` | `erd.html`（`/m/<slug>/erd.html`） | 資料表與關聯 |
| Traceability | 衍生自 entities + links（不需要存檔） | `trace.html`（`/m/<slug>/trace.html`） | 需求覆蓋、待決事項 |

## 共用 entity 與 typed links

- `entities.json`：`{ "entities": { "<id>": { label, note?, color?, type?, status?, owner?, createdAt, updatedAt } } }`
  - `type`：`service`、`datastore`、`queue`、`external`、`actor`、`decision`、`requirement`、`risk`、`milestone`、`flow`、`topic`
  - `status`：`proposed`、`pending`、`decided`、`deprecated`、`done`
  - 共用欄位（label／note／color）只存這一份；各視圖節點用 `"entity": "<id>"` 引用，不要複製 label/note/color 當唯一來源。
- `links.json`：`{ "links": [ { id, from: {view, node}, to: {view, node}, relation, label?, note? } ] }`
  - `view`：`mind`、`flow`、`arch`、`roadmap`、`erd`（`node: null` 表示整個視圖）
  - `relation`：`related`、`sameEntity`、`dependsOn`、`implements`、`blocks`、`owns`、`decides`、`tests`、`partOf`
  - `sameEntity`：兩端節點應指向同一個 entity（label/note/color 自動共用）
  - `implements`／`tests`：被 requirement entity 覆蓋的依據（traceability）
- 寫入方式：
  - 使用者／Claude 可 POST `/m/<slug>/entity?t=<token>`（`{id?, label, note?, color?, type?, status?, owner?}`）與 `/m/<slug>/link?t=<token>`（`{id?, from, to, relation, label?, note?}`）。
  - 也可直接編輯 `entities.json`／`links.json`（server 每 400ms 推 SSE `event: entities`／`event: links`）。
  - 每次寫入都會 append `events.log`（type `entity` / `link`）。

## 各視圖資料格式

### flow.json（支援多個流程，一個節點可 anchor 多個 flow）
```json
{
  "title": "平台流程",
  "flows": [
    {
      "id": "f-login",
      "title": "登入流程",
      "anchor": { "view": "mind", "node": "auth" },
      "nodes": [
        { "id": "auth", "kind": "start", "label": "登入與驗證", "entity": "e_auth" },
        { "id": "check", "kind": "decision", "label": "Token 有效?", "entity": "e_auth" },
        { "id": "ok", "kind": "process", "label": "建立 session" }
      ],
      "edges": [
        { "from": "auth", "to": "check" },
        { "from": "check", "to": "ok", "label": "yes" }
      ],
      "layout": { "auth": { "x": 20, "y": 30 } }
    },
    {
      "id": "f-refresh",
      "title": "Token 更新流程",
      "anchor": { "view": "mind", "node": "auth" },
      "nodes": [ { "id": "auth", "kind": "start", "label": "登入與驗證", "entity": "e_auth" } ],
      "edges": []
    }
  ]
}
```
- `anchor` 可指到 `mind` 或 `arch` 節點（`{view, node}`）；一個節點可以有多個 anchor 它的 flow。
- 每個 flow 有自己的 `nodes`／`edges`／`layout`；`id` 在 `flows` 內唯一。
- `kind`: `start` | `end` | `process` | `decision`，外加 flow.json 頂層 `kinds` 宣告的自訂 id（格式同 arch.json）。頁面頂部有 flow chips 切換；邊的 `label` 顯示在箭頭上。
- 舊格式（單一 `{title, nodes, edges}`）POST `/view` 時會自動包成 `flows: [{id:'default', ...}]`。

### arch.json
```json
{
  "title": "Platform architecture",
  "kinds": [ { "id": "cache", "label": "Cache" } ],
  "nodes": [
    { "id": "auth", "kind": "service", "label": "Auth Service", "entity": "e_auth" },
    { "id": "db", "kind": "datastore", "label": "PostgreSQL", "entity": "e_db" }
  ],
  "edges": [
    { "from": "auth", "to": "db", "style": "sync", "label": "SQL" }
  ],
  "groups": [
    { "id": "gcp", "label": "Google Cloud", "members": ["auth", "db"] }
  ],
  "layout": {}
}
```
`kind`: `service` | `datastore` | `queue` | `external` | `actor`，外加 `kinds` 宣告的自訂 id（`{ "id": "cache", "label": "Cache" }` 或字串 id；id 限 `A-Za-z0-9_-`）。自訂 kind 會出現在節點右鍵「更改類型」選單，label 用於節點 kind chip，外觀用預設樣式。`style`: `sync`（實線）| `async`（虛線）| `optional`（點線）| `hot`（粗線）。頁面要有 legend。

### roadmap.json
```json
{
  "items": [
    { "id": "beta", "label": "Beta", "entity": "e_beta", "start": "2026-03-01", "end": "2026-03-31", "dependsOn": [] }
  ],
  "milestones": [
    { "id": "launch", "label": "Public launch", "date": "2026-04-15", "status": "planned" }
  ],
  "today": "2026-12-22"
}
```
`status`: `planned` | `in-progress` | `done` | `blocked`。時間軸可標「today」線；milestone 可連 entity。

### erd.json
```json
{
  "tables": [
    { "id": "tenants", "label": "tenants", "entity": "e_tenant_db",
      "columns": [ { "name": "id", "type": "uuid", "pk": true } ] }
  ],
  "relations": [
    { "from": "users", "to": "tenants", "cardinality": "many-to-one", "label": "tenant_id" }
  ]
}
```

### trace.html（衍生，不存資料）
- 讀 `entities.json` + `links.json`：列出每個 requirement entity（狀態、owner），以及透過 `implements`／`tests` link 連到的各視圖節點；未覆蓋的標紅。
- 列出 `decision` entity 中 status !== `decided`/`deprecated` 的待決事項。
- 可自動更新（SSE entities／links）。

## 建立視圖 API

`POST /m/<slug>/view?t=<token>` 接受 `{ "view": "flow"|"arch"|"roadmap"|"erd", "data": ... }`，驗證後寫入 `<view>.json`、記 `view` 事件、推 SSE `view:<view>`，回傳 `{ok, view, lint}`。不要把不合 schema 的 JSON 直接交給 viewer。

## 內建 viewer（免手寫 HTML）

如果主題資料夾沒有 `flow.html`／`arch.html`／`roadmap.html`／`erd.html`／`trace.html`，server 會自動回退到 skill 內建的 `templates/viewer.html`（依 `__SLUG__`／`__VIEW__` 注入），該頁會：
- 讀對應的 `<view>.json` 與 `entities.json`（label/note/color 以 entity 為準）
- 畫 flow／arch 的節點與邊（async 虛線）、roadmap 時間軸與 today 線、ERD 表與關聯
- `trace.html` 讀 `entities.json`、`links.json`、`lint` 顯示需求覆蓋與待決 decision
- 用 SSE（`entities`、`links`、`view:<name>`）即時更新
- flow／arch viewer 以**右鍵選單**編輯：節點右鍵 → 改名（有 entity 時改 `entities.json` 的共用 label）／連線到其他節點／更改節點類型（flow：start/end/process/decision 與 flow.json `kinds` 自訂類型；arch：service/datastore/queue/external/actor 與 arch.json `kinds` 自訂類型）／刪除節點（含相關邊，選取節點後也可按 Delete/Backspace）；連線右鍵 → 刪除連線；畫布背景右鍵 → 新增節點（flow 另有刪除目前流程）；flow chip 右鍵 → 刪除該流程；arch 分組列右鍵 → 刪除分組；topbar「自動排列」icon button → 依分層自動重排節點、寫回 layout 並自動縮放填滿畫布；每次修改都 POST `/view`
- mind map 節點右鍵選單的「流程圖…」會列出 anchor 在此節點與全部既有 flow，並提供「＋ 新增流程…／新 flow name」：選既有 flow 會把節點（同 id／entity）加入並開啟 `/m/<slug>/flow.html?flow=<flowId>&focus=<nodeId>`；新增會建立 anchor 指向該 mind node 的 flow 後同樣開啟。節點選單會動態列出已連到的 `Flow › …`／`Arch › …` 連結（flow anchor/包含節點、arch 同 id 節點、或 `links.json` 中 `mind` 節點連到 flow/arch 的 link）。右鍵「架構圖…」列出 arch 節點：選既有節點會建立 `related` link（同 id 則直接開啟）並開 `/m/<slug>/arch.html?focus=<nodeId>`；「＋ 新增架構節點」以同 node id 加入 `arch.json` 後開啟。viewer 讀 `?flow=` 選 flow、`?focus=` 選取並置中該節點。地圖上有 flow/arch 連結的節點會顯示可點擊 badge（flow title 或「架構」），點擊直接開啟對應 view 並 focus 該節點。
- flow viewer 有多個 flow 時顯示 flow chips；+ Node／+ Edge 只改目前選中的 flow

需要更華麗的視圖時，可在主題資料夾放同名 HTML 覆寫（仍遵守 `live-sync.md`）。

## 討論對話（viewer）

所有 viewer 頁都有與主題頁相同的浮動可拖拉對話面板（`chat.json`、SSE `chat`、抽取 `discussion-map:<slug>:panel` 位置）：點選 flow/arch 節點會設定「Discussing: <label>」上下文（純前端，不通知 Claude），送出訊息才 POST `/message` 並帶 `nodeId`／`label`。

## 一致性檢查（lint）

- `GET /m/<slug>/lint` 回傳 `{ ok, summary, issues }`；或執行 `node lint-topic.mjs docs/discussions/<slug>`（加 `--json` 輸出 JSON，有 error 回 exit 1）。
- 檢查：`missing-entity`、`orphan-entity`、`dangling-link`、`same-entity-mismatch`、`unknown-relation`、`unknown-type`、`unknown-status`、`trace-gap`、`open-decision`。
- 每次修改 entities／links／視圖檔案後、回覆使用者前，Claude 應跑一次 lint，把 error／warning 列給使用者。
