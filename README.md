# discussion-map-skill

A Claude Code plugin/skill that opens a **live, two-way editable discussion mind map** for any planning, design, or decision topic.

- **One shared HTTP server** (default `127.0.0.1:8788`) manages every session's topics.
- Each Claude session owns its topic(s) under `docs/discussions/<slug>/`.
- **Claude → browser**: edits to `data.json` / `chat.json` push instantly over SSE — only to that topic's page.
- **Browser → Claude**: Submit or a chat message writes `events.log`; that session's `Monitor` receives `MAP EVENT ...` and only that session reacts.
- **Floating draggable chat panel** inside the HTML for the topic conversation.
- **Multi-view topics for large projects**: independent flowchart / architecture / roadmap / ERD views can share identity through `entities.json` (label/note/color + type/status/owner) and typed `links.json` relations (`implements`, `dependsOn`, `tests`, …); a built-in linter reports missing entities, dangling links, trace gaps and open decisions.
- **Clicking a node** instantly shows "Discussing: <label>" in the panel and attaches `nodeId`/`label` to the next message — but clicking **never** notifies or wakes the Claude session. Only Send / Submit does.
- Reopen VSCode → server auto-wakes via an optional `folderOpen` task → bookmark `http://127.0.0.1:8788/` → say "continue discussion" to resume, read unread events, and take ownership.

## Screenshots

![Discussion map overview](screenshots/overview.png)

*Light view with a selected node and the floating Discussion panel.*

![Dark theme with sub-labels](screenshots/dark.png)

*Dark theme with node sub-labels enabled.*

![Context menu](screenshots/context-menu.png)

*Right-click a node to change color, favorite, rename, or delete it.*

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

- New topic: ask Claude "open a discussion map for X" (or "map out X").
- Resume after reopening VSCode: say "continue discussion" (or "resume <slug>").
- Topic home page: `http://127.0.0.1:8788/` (lists topics with unread counts).
- Port override: set `DISCUSSION_MAP_PORT` (default `8788`).
- Manual control: `node <skill-dir>/server.mjs --ensure` / `--stop` where `<skill-dir>` is the skill's directory (`.claude/skills/discussion-map/` for manual install, or the plugin's `skills/discussion-map/`).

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
| `skills/discussion-map/submit.js` | Browser submit helper inlined into the topic HTML |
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
| POST | `/m/<slug>/submit?t=<token>` | Submit edited tree (≤ 256 KB) |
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
- Last write wins when Claude edits `data.json` while a submit lands.

## Open source credits

- [agent-html-skills](https://github.com/f-labs-io/agent-html-skills) (MIT License, © 2026 f-labs-io / Fiverr Labs) — `html-mind-map` editor interaction and visual guidance; `submit-handler.js` envelope design; `submit.js` is adapted from it.
- [superpowers](https://github.com/obra/superpowers) (MIT License, © 2025 Jesse Vincent) — brainstorming / design / planning workflow concepts.
- Node.js built-in modules (`node:http`, `node:fs`, `node:path`, `node:crypto`, `node:child_process`) — no third-party dependencies.

## License

MIT — see [LICENSE](LICENSE).
