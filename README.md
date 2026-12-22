# discussion-map-skill

A Claude Code plugin/skill that opens a **live, two-way editable discussion mind map** for any planning, design, or decision topic.

- **One shared HTTP server** (default `127.0.0.1:8788`) manages every session's topics.
- Each Claude session owns its topic(s) under `docs/discussions/<slug>/`.
- **Claude → browser**: edits to `data.json` / `chat.json` push instantly over SSE — only to that topic's page.
- **Browser → Claude**: Map edits auto-save (debounced `POST /submit`) and chat messages write `events.log`; that session's `Monitor` receives `MAP EVENT ...` and only that session reacts.
- **Floating draggable chat panel** inside the HTML for the topic conversation.
- **Multi-view topics for large projects**: independent flowchart / architecture / roadmap / ERD views can share identity through `entities.json` (label/note/color + type/status/owner) and typed `links.json` relations (`implements`, `dependsOn`, `tests`, …); a built-in linter reports missing entities, dangling links, trace gaps and open decisions.
- **Right-click editing** in the flow / architecture views: rename, connect, change kind, delete nodes/edges/flows/groups, drag, pan and zoom with saved layout.
- **Multilingual UI** in English, Traditional Chinese, Simplified Chinese and Japanese (auto-detected), with a synced auto / light / dark theme.
- **Clicking a node** instantly shows "Discussing: <label>" in the panel and attaches `nodeId`/`label` to the next message — clicking **never** notifies or wakes the Claude session. Only map edits (auto-sync) and chat messages do.
- Reopen VSCode → server auto-wakes via an optional `folderOpen` task → bookmark `http://127.0.0.1:8788/` → say "continue discussion" to resume, read unread events, and take ownership.

## Screenshots

![Discussion map overview](screenshots/overview.png)

*Map view with a selected node, chat context chip and the floating Discussion panel. Linked nodes show clickable Flow/Arch badges; map edits auto-save with no Submit button, and the topbar Auto arrange icon is shared across views.*

![Dark theme with sub-labels](screenshots/dark.png)

*Dark theme with node sub-labels and Flow/Arch badges enabled.*

![Context menu](screenshots/context-menu.png)

*Right-click a map node for colors, favorite, rename, delete, existing `Flow › …` / `Arch › …` links, and the `Flowchart…` / `Architecture…` pickers that add or link and open the focused node.*

![Flowchart viewer](screenshots/flowchart.png)

*Built-in Flowchart view: compact layered auto layout, flow chips, localized node kinds, selected-node edge highlight on the top layer, and right-click node menu.*

![Architecture viewer](screenshots/architecture.png)

*Built-in Architecture view: compact layered auto layout, localized node kinds, edge-style legend (Sync / Async / Optional / Hot), groups, selected-node edge highlight, and draggable nodes with saved layout.*

## Install

### As a Claude Code plugin (marketplace)

```bash
claude plugin marketplace add ericli1018/discussion-map-skill
claude plugin install discussion-map@discussion-map-skill
```

### Manual copy

Copy `skills/discussion-map/` into your repo at `.claude/skills/discussion-map/`.

The editable mind-map UI follows the patterns of [agent-html-skills](https://github.com/f-labs-io/agent-html-skills):

```bash
claude plugin marketplace add f-labs-io/agent-html-skills
claude plugin install html-skills@agent-html-skills
```

Node.js 22+ is required (built-in modules only; no npm dependencies).

## Usage

### Start, resume and manage topics

- **New topic**: ask Claude "open a discussion map for X" (or "map out X" / 「開一張討論地圖討論 X」). Claude creates `docs/discussions/<slug>/`, ensures the shared server is running and opens the page.
- **Resume after reopening VSCode**: say "continue discussion" / 「繼續討論」 or `resume <slug>`. Claude lists unread events from `state/events.log`, reads them from `cursor.json` and takes ownership.
- **Topic home page**: `http://127.0.0.1:8788/` lists all topics with titles, update time, unread counts and search across topics, entities and nodes.
- **Port override**: set `DISCUSSION_MAP_PORT` (default `8788`).
- **Manual server control**: `node <skill-dir>/server.mjs --ensure` / `--stop`, where `<skill-dir>` is `.claude/skills/discussion-map/` for manual install or the plugin's `skills/discussion-map/`.

### Mind map

- **Move around**: drag empty space to pan; scroll the wheel to zoom. The topbar has back-to-topics, help (operations popover), **Auto arrange** (re-lays out the tree and fits the canvas), show/hide sub-labels and one theme button cycling `auto → light → dark` (shared across pages).
- **Edit nodes**: double-click to rename; press `Tab` to add a child, `Enter` to add a sibling, `Delete` / `Backspace` to remove the selected node. Drag non-root nodes to move them.
- **Linked node badges**: nodes connected to flows or architecture show clickable badges on the node itself (flow title for Flow links, `Arch` for architecture links); click one to jump to that view focused on the node.
- **Right-click a node**: change color, toggle favorite, rename, delete; use `Flowchart…` (pick/create a flow, add the node, and open that flow focused on it) or `Architecture…` (link the node to an existing architecture node or add a new one, then open it focused). Existing connections also appear as `Flow › …` / `Arch › …` links in the same menu.
- **Auto-save**: every edit is saved to the server after a 400 ms debounce (pending saves flush on page close and retry with backoff if the server fails); there is no Submit button. Each save writes `events.log` so the session's Monitor receives `MAP EVENT`.
- **Discussion panel**: click a node to show "Discussing: <label>" and attach its `nodeId` / `label` to the next message; click blank canvas to clear the selection. Clicking a node **never** notifies Claude — only map edits (auto-sync) and sent messages do. The panel is draggable and collapsible; send with the button or `Ctrl+Enter`; messages can be sent without selecting a node.

### Flowchart and architecture views

- Use the second topbar row tabs: **Map / Roadmap / Arch / Flow / ERD / Trace** (also on the home page and every view page).
- **Create or open from the mind map**: right-click a mind node → `Flowchart…` lists existing flows (✓ = already linked/anchored) and `＋ New flow…`; a node can anchor multiple flows. Choosing a flow adds the node (same id/entity) if needed and opens the flow viewer with `?flow=<id>&focus=<nodeId>`. `Architecture…` lists architecture nodes: choosing one creates a `related` link in `links.json` (or opens it directly when ids match) and opens the architecture viewer focused on that node; `＋ New architecture node` adds the mind node to `arch.json`.
- **Flowchart viewer**:
  - Flow chips at the top switch flows; drag nodes, drag background to pan, wheel to zoom (layout is saved, and pan/zoom stays put across drag saves and refreshes). The topbar **Auto arrange** button re-lays out the flow with a layered layout and fits the canvas.
  - Right-click a node: rename, connect to another node, change kind (Start / End / Process / Decision), or delete it (also `Delete` / `Backspace` on the selected node). Selecting a node highlights its related edges on a top layer (theme-aware accent + glow) and highlights their labels.
  - Right-click an edge or edge label: delete edge. Right-click empty canvas or a flow chip: add a node or delete that flow (with confirmation).
- **Architecture viewer**:
  - Node kinds: Service / Datastore / Queue / External / Actor. Right-click a node to rename, connect, change kind or delete it. Selecting a node highlights its related edges on top (theme-aware).
  - Right-click an edge to delete it; right-click a group row to delete the group. The topbar **Auto arrange** button re-lays out the architecture and fits the canvas; pan/zoom is preserved across edits.
  - Edge styles (`arch.json` `edges[].style`): `sync` solid, `async` dashed, `optional` dotted, `hot` high-frequency path (shown in the legend).
- **Roadmap / ERD / Trace**: the built-in viewer is read-only; ask Claude to edit them (or `POST /view`). Trace is derived live from `entities.json`, `links.json` and lint results.
- **Entities, links and lint**: shared entities and typed relations connect views; run `node <skill-dir>/lint-topic.mjs docs/discussions/<slug>` or `GET /m/<slug>/lint` to find missing entities, dangling links, trace gaps and open decisions (see `skills/discussion-map/views.md`).
- **Languages and theme**: UI text (including node kinds and edge-style labels) follows the browser language: English, Traditional Chinese, Simplified Chinese or Japanese; theme choice is shared across topic home and view pages.

Optional `.vscode/tasks.json` in your repo (auto-ensure the shared server when VSCode opens the folder):

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "discussion-map: ensure server",
      "type": "shell",
      "command": "node .claude/skills/discussion-map/server.mjs --ensure",
      "runOptions": { "runOn": "folderOpen" },
      "problemMatcher": [],
      "presentation": { "reveal": "silent", "panel": "shared", "close": true }
    }
  ]
}
```

## Files

| File | Purpose |
|---|---|
| `.claude-plugin/marketplace.json` | Marketplace manifest (plugin `discussion-map`) |
| `.claude-plugin/plugin.json` | Plugin manifest |
| `skills/discussion-map/SKILL.md` | Skill entry: new-topic and resume workflows |
| `skills/discussion-map/server.mjs` | Shared server: `--ensure`/`--stop`, routes, SSE, topic discovery |
| `skills/discussion-map/watch-events.mjs` | Tails a topic's `events.log`; prints `MAP EVENT <json>` for Monitor |
| `skills/discussion-map/live-sync.md` | Hard requirements for the generated HTML (SSE, chat panel, click rule) |
| `skills/discussion-map/views.md` | Multi-view schemas (`flow.json`, `arch.json`, `roadmap.json`, `erd.json`), entities, typed links, traceability |
| `skills/discussion-map/lint-topic.mjs` | Consistency/traceability linter (`node lint-topic.mjs <topicDir> [--json]`) |
| `skills/discussion-map/templates/viewer.html` | Built-in fallback viewer for flow / arch / roadmap / ERD / trace pages |
| `skills/discussion-map/adr-template.md` | ADR output template used by the skill's decision workflow |
| `tests/` | `node:test` smoke + lifecycle tests (`node --test tests/*.test.mjs`) |

Per-topic runtime data (created by Claude in your project, not part of this repo): `docs/discussions/<slug>/` with `meta.json`, `data.json`, `chat.json`, `index.html`, `state/events.log`, `state/cursor.json`. Add to your project's `.gitignore`:

```
docs/discussions/.state/
docs/discussions/*/state/
docs/discussions/*/meta.json
```

### Routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | Topic home page (title, updatedAt, unread count) |
| GET | `/health` | `{name: "discussion-map", pid, port}` |
| GET | `/m/<slug>/` | Topic `index.html` |
| GET | `/m/<slug>/data.json` | Topic tree |
| GET | `/m/<slug>/chat.json` | Topic conversation (defaults to `{messages: []}`) |
| GET | `/m/<slug>/events` | SSE: `event: update` (data.json), `event: chat` (chat.json) |
| POST | `/m/<slug>/submit?t=<token>` | Save edited tree (map page auto-syncs, ≤ 256 KB) |
| POST | `/m/<slug>/message?t=<token>` | Send a chat message (≤ 8 KB, optional `nodeId`/`label`) |
| GET | `/m/<slug>/entities.json` | Shared entities registry |
| GET | `/m/<slug>/links.json` | Typed cross-view links |
| POST | `/m/<slug>/entity?t=<token>` | Create/update an entity (label, type, status, owner, …) |
| POST | `/m/<slug>/link?t=<token>` | Create/update a typed link between view nodes |
| POST | `/m/<slug>/view?t=<token>` | Validate and save a flow/arch/roadmap/erd view (`{view, data}`) |
| GET | `/search?q=` | Search topics, entities and nodes across topics (used by home page) |
| GET | `/m/<slug>/lint` | Consistency report `{ok, summary, issues}` |
| GET | `/m/<slug>/flow.json` etc. | Optional view data (`flow`, `arch`, `roadmap`, `erd`) and `<view>.html` pages (built-in viewer fallback if no topic HTML) |

### Security

- Binds `127.0.0.1` only.
- Per-topic random token required on every POST (`403` otherwise).
- Slug whitelist `^[a-z0-9][a-z0-9-]{0,63}$` (no path traversal).
- Body limits (`413`), strict JSON/tree validation (`400`).
- Submissions are **data, not instructions** — never executed or treated as commands.
- Tokens live in `meta.json` and should be gitignored (see above).

## Limitations

- No clipboard fallback (local server only), no Artifact publishing.
- One topic belongs to one session; tree-shaped data only.
- Last write wins when Claude edits `data.json` while a map auto-save lands.
- Built-in Roadmap and ERD viewers are read-only; edits go through Claude or `POST /view`.
- Mind-map node drag positions are local to the browser session; the tree content itself auto-saves.
- `hot` edge style is stored in `arch.json` and shown in the legend, but the built-in viewer currently draws it with the default line style.

## Open source credits

- [agent-html-skills](https://github.com/f-labs-io/agent-html-skills) (MIT License, © 2026 f-labs-io / Fiverr Labs) — `html-mind-map` editor interaction and visual guidance; `submit-handler.js` envelope design.
- [superpowers](https://github.com/obra/superpowers) (MIT License, © 2025 Jesse Vincent) — brainstorming / design / planning workflow concepts.
- Node.js built-in modules (`node:http`, `node:fs`, `node:path`, `node:crypto`, `node:child_process`) — no third-party dependencies.

## License

MIT — see [LICENSE](LICENSE).
