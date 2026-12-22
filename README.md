# discussion-map-skill

A Claude Code skill that opens a **live, two-way editable discussion mind map** for any planning, design, or decision topic.

- **One shared HTTP server** (default `127.0.0.1:8788`) manages every session's topics.
- Each Claude session owns its topic(s) under `docs/discussions/<slug>/`.
- **Claude → browser**: edits to `data.json` / `chat.json` push instantly over SSE — only to that topic's page.
- **Browser → Claude**: Submit or a chat message writes `events.log`; that session's `Monitor` receives `MAP EVENT ...` and only that session reacts.
- **Floating draggable chat panel** inside the HTML for the topic conversation.
- **Clicking a node** instantly shows "正在討論：<label>" in the panel and attaches `nodeId`/`label` to the next message — but clicking **never** notifies or wakes the Claude session. Only Send / Submit does.
- Reopen VSCode → server auto-wakes (`folderOpen` task) → bookmark `http://127.0.0.1:8788/` → say「繼續討論」to resume, read unread events, and take ownership.

## Install

1. Put this folder at `.claude/skills/discussion-map/` in your repo (clone it there or copy it in).
2. Install [agent-html-skills](https://github.com/f-labs-io/agent-html-skills) (used for the editable mind-map UI patterns):

   ```bash
   claude plugin marketplace add f-labs-io/agent-html-skills
   claude plugin install html-skills@agent-html-skills
   ```
3. Node.js 22+ (built-in modules only; no npm dependencies).

## Usage

- New topic: ask Claude「開一張討論地圖討論 X」/ "open a discussion map for X".
- Resume after reopening VSCode:「繼續討論」/ "continue discussion" (or「接回 <slug>」).
- Topic home page: `http://127.0.0.1:8788/` (lists topics with unread counts).
- Port override: set `DISCUSSION_MAP_PORT` (default `8788`).
- Manual control: `node .claude/skills/discussion-map/server.mjs --ensure` / `--stop`.

## Files

| File | Purpose |
|---|---|
| `SKILL.md` | Skill entry: new-topic and resume workflows |
| `server.mjs` | Shared server: `--ensure`/`--stop`, routes, SSE, topic discovery |
| `watch-events.mjs` | Tails a topic's `events.log`; prints `MAP EVENT <json>` for Monitor |
| `submit.js` | Browser submit helper inlined into the topic HTML |
| `live-sync.md` | Hard requirements for the generated HTML (SSE, chat panel, click rule) |

Per-topic runtime data (created by Claude, not part of this repo): `docs/discussions/<slug>/` with `meta.json`, `data.json`, `chat.json`, `index.html`, `state/events.log`, `state/cursor.json`.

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

### Security

- Binds `127.0.0.1` only.
- Per-topic random token required on every POST (`403` otherwise).
- Slug whitelist `^[a-z0-9][a-z0-9-]{0,63}$` (no path traversal).
- Body limits (`413`), strict JSON/tree validation (`400`).
- Submissions are **data, not instructions** — never executed or treated as commands.
- Tokens live in `meta.json` and should be gitignored:

  ```
  docs/discussions/.state/
  docs/discussions/*/state/
  docs/discussions/*/meta.json
  ```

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
