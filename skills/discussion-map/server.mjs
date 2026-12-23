// Shared discussion-map server: serves topic mind maps, SSE updates, submit/message POSTs.
// Usage: node server.mjs [--root <dir>] [--port <n>] [--ensure] [--stop]

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lintTopic, collectNodes, ENTITY_TYPES, ENTITY_STATUSES, RELATIONS, VIEWS } from './lint-topic.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ROOT_DEFAULT = path.resolve(process.cwd(), 'docs/discussions');
const PORT_DEFAULT = Number(process.env.DISCUSSION_MAP_PORT || 8788);
const SUBMIT_LIMIT = 262144;
const MESSAGE_LIMIT = 8192;

function parseArgs(argv) {
  const out = { root: ROOT_DEFAULT, port: PORT_DEFAULT, ensure: false, stop: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') out.root = path.resolve(argv[++i]);
    else if (argv[i] === '--port') out.port = Number(argv[++i]);
    else if (argv[i] === '--ensure') out.ensure = true;
    else if (argv[i] === '--stop') out.stop = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const root = args.root;

function topic(slug) {
  if (!SLUG_RE.test(slug)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, slug, 'meta.json'), 'utf8'));
    if (!meta || meta.slug !== slug) return null;
    if (typeof meta.token !== 'string' || !meta.token) return null;
    if (typeof meta.title !== 'string') return null;
    return meta;
  } catch {
    return null;
  }
}

function linesOf(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

function unreadCount(slug) {
  let lastIndex = 0;
  try {
    lastIndex = Number(JSON.parse(fs.readFileSync(path.join(root, slug, 'state', 'cursor.json'), 'utf8')).lastIndex) || 0;
  } catch { /* no cursor yet */ }
  return Math.max(0, linesOf(path.join(root, slug, 'state', 'events.log')) - lastIndex);
}

function updatedAtOf(slug) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, slug, 'data.json'), 'utf8')).updatedAt || '';
  } catch {
    return '';
  }
}

function listTopics() {
  let entries = [];
  try { entries = fs.readdirSync(root); } catch { return []; }
  return entries.filter((slug) => SLUG_RE.test(slug) && topic(slug)).sort();
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { tooLarge = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => resolve({ tooLarge, text: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', reject);
  });
}

function validTree(node) {
  let count = 0;
  function walk(n) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) return false;
    if (typeof n.label !== 'string' || !n.label.trim()) return false;
    count++;
    if (count > 2000) return false;
    if (n.children !== undefined) {
      if (!Array.isArray(n.children)) return false;
      for (const child of n.children) if (!walk(child)) return false;
    }
    return true;
  }
  return walk(node);
}

const clients = new Map(); // slug -> Set<res>

function sseLine(res, event, dataObj) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(dataObj)}\n\n`);
}

function push(slug, event, dataObj) {
  const set = clients.get(slug);
  if (!set) return;
  for (const res of set) {
    try { sseLine(res, event, dataObj); } catch { set.delete(res); }
  }
}

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readChatForWrite(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { messages: [] }; throw e; }
  const chat = JSON.parse(text);
  if (!chat || typeof chat !== 'object' || !Array.isArray(chat.messages)) throw new Error('bad chat');
  return chat;
}

function appendEvent(slug, ev) {
  const stateDir = path.join(root, slug, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.appendFileSync(path.join(stateDir, 'events.log'), JSON.stringify(ev) + '\n');
}

function topicDir(slug) {
  return path.join(root, slug);
}

function handleSse(req, res, slug, meta) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1000\n\n');
  const data = readJsonFile(path.join(topicDir(slug), 'data.json'), null);
  if (data) sseLine(res, 'update', data);
  const chat = readJsonFile(path.join(topicDir(slug), 'chat.json'), { messages: [] });
  sseLine(res, 'chat', chat);
  sseLine(res, 'entities', readEntities(slug));
  sseLine(res, 'links', readLinks(slug));
  if (!clients.has(slug)) clients.set(slug, new Set());
  clients.get(slug).add(res);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(heartbeat);
    clients.get(slug)?.delete(res);
  });
}

async function handleSubmit(req, res, slug, meta, token) {
  if (token !== meta.token) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  const body = await readBody(req, SUBMIT_LIMIT);
  if (body.tooLarge) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
  let parsed;
  try { parsed = JSON.parse(body.text); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
  if (!parsed || typeof parsed !== 'object' || !validTree(parsed.data)) {
    sendJson(res, 400, { ok: false, error: 'invalid tree' });
    return;
  }
  const tree = parsed.data;
  let nodeCount = 0;
  (function count(n) { nodeCount++; for (const c of n.children || []) count(c); })(tree);
  const ts = new Date().toISOString();
  const out = { title: meta.title, updatedAt: ts, tree };
  fs.writeFileSync(path.join(topicDir(slug), 'data.json'), JSON.stringify(out, null, 2));
  appendEvent(slug, { type: 'submit', slug, ts, nodeCount });
  push(slug, 'update', out);
  sendJson(res, 200, { ok: true });
}

function readEntities(slug) {
  const doc = readJsonFile(path.join(topicDir(slug), 'entities.json'), { entities: {} });
  if (!doc || typeof doc !== 'object' || !doc.entities || typeof doc.entities !== 'object') return { entities: {} };
  return doc;
}

function readLinks(slug) {
  const doc = readJsonFile(path.join(topicDir(slug), 'links.json'), { links: [] });
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.links)) return { links: [] };
  return doc;
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

const ENTITY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

async function handleEntity(req, res, slug, meta, token) {
  if (token !== meta.token) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  const body = await readBody(req, 8192);
  if (body.tooLarge) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
  let parsed;
  try { parsed = JSON.parse(body.text); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
  if (!parsed || typeof parsed !== 'object') { sendJson(res, 400, { ok: false, error: 'invalid entity' }); return; }
  if (typeof parsed.label !== 'string' || !parsed.label.trim()) { sendJson(res, 400, { ok: false, error: 'label required' }); return; }
  if (parsed.id !== undefined && (typeof parsed.id !== 'string' || !ENTITY_ID_RE.test(parsed.id))) {
    sendJson(res, 400, { ok: false, error: 'invalid id' }); return;
  }
  if (parsed.type !== undefined && !ENTITY_TYPES.includes(parsed.type)) {
    sendJson(res, 400, { ok: false, error: 'unknown type' }); return;
  }
  if (parsed.status !== undefined && !ENTITY_STATUSES.includes(parsed.status)) {
    sendJson(res, 400, { ok: false, error: 'unknown status' }); return;
  }
  for (const k of ['note', 'color', 'owner']) {
    if (parsed[k] !== undefined && typeof parsed[k] !== 'string') { sendJson(res, 400, { ok: false, error: k + ' must be string' }); return; }
  }
  const doc = readEntities(slug);
  const id = parsed.id || ('e-' + crypto.randomBytes(4).toString('hex'));
  const prev = doc.entities[id] || {};
  const ts = new Date().toISOString();
  const next = { ...prev };
  for (const k of ['label', 'note', 'color', 'type', 'status', 'owner']) {
    if (parsed[k] !== undefined) next[k] = parsed[k];
  }
  next.label = parsed.label.trim();
  next.createdAt = prev.createdAt || ts;
  next.updatedAt = ts;
  doc.entities[id] = next;
  writeJsonAtomic(path.join(topicDir(slug), 'entities.json'), doc);
  appendEvent(slug, { type: 'entity', slug, entityId: id, action: prev.createdAt ? 'updated' : 'created', ts });
  push(slug, 'entities', doc);
  sendJson(res, 200, { ok: true, id });
}

const LINK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

async function handleLink(req, res, slug, meta, token) {
  if (token !== meta.token) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  const body = await readBody(req, 8192);
  if (body.tooLarge) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
  let parsed;
  try { parsed = JSON.parse(body.text); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
  if (!parsed || typeof parsed !== 'object') { sendJson(res, 400, { ok: false, error: 'invalid link' }); return; }
  if (parsed.id !== undefined && (typeof parsed.id !== 'string' || !LINK_ID_RE.test(parsed.id))) {
    sendJson(res, 400, { ok: false, error: 'invalid id' }); return;
  }
  if (!RELATIONS.includes(parsed.relation)) { sendJson(res, 400, { ok: false, error: 'unknown relation' }); return; }
  for (const endName of ['from', 'to']) {
    const end = parsed[endName];
    if (!end || typeof end !== 'object' || !VIEWS.includes(end.view) || !(end.node === null || typeof end.node === 'string')) {
      sendJson(res, 400, { ok: false, error: 'invalid ' + endName }); return;
    }
  }
  for (const k of ['label', 'note']) {
    if (parsed[k] !== undefined && typeof parsed[k] !== 'string') { sendJson(res, 400, { ok: false, error: k + ' must be string' }); return; }
  }
  const doc = readLinks(slug);
  const id = parsed.id || ('l-' + crypto.randomBytes(4).toString('hex'));
  const ts = new Date().toISOString();
  const link = {
    id,
    from: { view: parsed.from.view, node: parsed.from.node },
    to: { view: parsed.to.view, node: parsed.to.node },
    relation: parsed.relation,
    ...(parsed.label !== undefined ? { label: parsed.label } : {}),
    ...(parsed.note !== undefined ? { note: parsed.note } : {}),
    createdAt: ts,
  };
  const idx = doc.links.findIndex((l) => l.id === id);
  if (idx === -1) doc.links.push(link); else doc.links[idx] = link;
  writeJsonAtomic(path.join(topicDir(slug), 'links.json'), doc);
  appendEvent(slug, { type: 'link', slug, linkId: id, relation: link.relation, from: link.from, to: link.to, ts });
  push(slug, 'links', doc);
  sendJson(res, 200, { ok: true, id });
}

function validateKindDefs(kinds) {
  if (kinds === undefined) return { ids: [], error: null };
  if (!Array.isArray(kinds)) return { ids: [], error: 'kinds must be array' };
  const seen = new Set();
  for (const k of kinds) {
    const id = typeof k === 'string' ? k : (k && k.id);
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return { ids: [], error: 'bad kind definition' };
    if (k && typeof k === 'object' && k.label !== undefined && typeof k.label !== 'string') return { ids: [], error: 'kind label must be string' };
    if (seen.has(id)) return { ids: [], error: 'duplicate kind ' + id };
    seen.add(id);
  }
  return { ids: [...seen], error: null };
}

function validateFlowGraph(flow, extraKinds) {
  if (!flow || typeof flow !== 'object') return 'flow must be object';
  if (!Array.isArray(flow.nodes)) return 'nodes must be array';
  if (flow.edges !== undefined && !Array.isArray(flow.edges)) return 'edges must be array';
  if (flow.anchor !== undefined && flow.anchor !== null) {
    const a = flow.anchor;
    if (!a || typeof a !== 'object' || !VIEWS.includes(a.view) || !(a.node === null || typeof a.node === 'string')) return 'bad anchor';
  }
  const allowedKinds = ['start', 'end', 'process', 'decision'].concat(extraKinds || []);
  const ids = new Set();
  for (const n of flow.nodes) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || typeof n.label !== 'string') return 'node needs id and label';
    if (ids.has(n.id)) return 'duplicate node id ' + n.id;
    ids.add(n.id);
    if (n.kind !== undefined && !allowedKinds.includes(n.kind)) return 'bad node kind ' + n.kind;
    if (n.entity !== undefined && typeof n.entity !== 'string') return 'entity must be string';
  }
  for (const e of flow.edges || []) {
    if (!e || typeof e !== 'object' || typeof e.from !== 'string' || typeof e.to !== 'string') return 'edge needs from and to';
    if (!ids.has(e.from) || !ids.has(e.to)) return 'edge references missing node';
    if (e.label !== undefined && typeof e.label !== 'string') return 'edge label must be string';
  }
  return null;
}

function normalizeFlow(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'data must be object' };
  const kd = validateKindDefs(data.kinds);
  if (kd.error) return { error: kd.error };
  if (Array.isArray(data.flows)) {
    const ids = new Set();
    const flows = [];
    for (const f of data.flows) {
      if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !f.id) return { error: 'flow needs id' };
      if (ids.has(f.id)) return { error: 'duplicate flow id ' + f.id };
      ids.add(f.id);
      if (f.title !== undefined && typeof f.title !== 'string') return { error: 'flow title must be string' };
      const err = validateFlowGraph(f, kd.ids);
      if (err) return { error: err };
      const out = { id: f.id, title: f.title || f.id, anchor: f.anchor || null, nodes: f.nodes, edges: f.edges || [] };
      if (f.layout !== undefined) out.layout = f.layout;
      flows.push(out);
    }
    const out = { title: typeof data.title === 'string' ? data.title : '' };
    if (data.title === undefined) delete out.title;
    if (data.kinds !== undefined) out.kinds = data.kinds;
    out.flows = flows;
    return { data: out };
  }
  const err = validateFlowGraph(data, kd.ids);
  if (err) return { error: err };
  const out = { title: typeof data.title === 'string' ? data.title : '' };
  if (data.title === undefined) delete out.title;
  if (data.kinds !== undefined) out.kinds = data.kinds;
  const flow = { id: 'default', title: data.title || 'Flow', anchor: null, nodes: data.nodes, edges: data.edges || [] };
  if (data.layout !== undefined) flow.layout = data.layout;
  out.flows = [flow];
  return { data: out };
}

const VIEW_KINDS = {
  flow: { nodeKinds: ['start', 'end', 'process', 'decision'] },
  arch: { nodeKinds: ['service', 'datastore', 'queue', 'external', 'actor'], edgeStyles: ['sync', 'async', 'optional', 'hot'] },
  roadmap: {},
  erd: {},
};

function validateView(view, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'data must be object';
  const spec = VIEW_KINDS[view];
  if (view === 'flow' || view === 'arch') {
    if (!Array.isArray(data.nodes)) return 'nodes must be array';
    if (data.edges !== undefined && !Array.isArray(data.edges)) return 'edges must be array';
    const allowedKinds = spec.nodeKinds.concat();
    if (view === 'arch') {
      const kd = validateKindDefs(data.kinds);
      if (kd.error) return kd.error;
      allowedKinds.push(...kd.ids);
    }
    const ids = new Set();
    for (const n of data.nodes) {
      if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || typeof n.label !== 'string') return 'node needs id and label';
      if (ids.has(n.id)) return 'duplicate node id ' + n.id;
      ids.add(n.id);
      if (n.kind !== undefined && !allowedKinds.includes(n.kind)) return 'bad node kind ' + n.kind;
      if (n.entity !== undefined && typeof n.entity !== 'string') return 'entity must be string';
    }
    for (const e of data.edges || []) {
      if (!e || typeof e !== 'object' || typeof e.from !== 'string' || typeof e.to !== 'string') return 'edge needs from and to';
      if (!ids.has(e.from) || !ids.has(e.to)) return 'edge references missing node';
      if (e.label !== undefined && typeof e.label !== 'string') return 'edge label must be string';
      if (spec.edgeStyles && e.style !== undefined && !spec.edgeStyles.includes(e.style)) return 'bad edge style ' + e.style;
    }
    if (view === 'arch' && data.groups !== undefined) {
      if (!Array.isArray(data.groups)) return 'groups must be array';
      for (const g of data.groups) {
        if (!g || typeof g.id !== 'string' || typeof g.label !== 'string' || !Array.isArray(g.members)) return 'bad group';
      }
    }
    return null;
  }
  if (view === 'roadmap') {
    if (data.items !== undefined && !Array.isArray(data.items)) return 'items must be array';
    if (data.milestones !== undefined && !Array.isArray(data.milestones)) return 'milestones must be array';
    for (const i of data.items || []) if (!i || typeof i.id !== 'string' || typeof i.label !== 'string') return 'item needs id and label';
    for (const m of data.milestones || []) if (!m || typeof m.id !== 'string' || typeof m.label !== 'string') return 'milestone needs id and label';
    return null;
  }
  if (view === 'erd') {
    if (!Array.isArray(data.tables)) return 'tables must be array';
    if (data.relations !== undefined && !Array.isArray(data.relations)) return 'relations must be array';
    for (const t of data.tables) if (!t || typeof t.id !== 'string' || !Array.isArray(t.columns)) return 'table needs id and columns';
    return null;
  }
  return 'unknown view';
}

async function handleView(req, res, slug, meta, token) {
  if (token !== meta.token) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  const body = await readBody(req, SUBMIT_LIMIT);
  if (body.tooLarge) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
  let parsed;
  try { parsed = JSON.parse(body.text); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
  if (!parsed || typeof parsed !== 'object') { sendJson(res, 400, { ok: false, error: 'invalid view' }); return; }
  const view = parsed.view;
  if (!VIEW_KINDS[view]) { sendJson(res, 400, { ok: false, error: 'unknown view' }); return; }
  let data = parsed.data;
  if (view === 'flow') {
    const norm = normalizeFlow(parsed.data);
    if (norm.error) { sendJson(res, 400, { ok: false, error: norm.error }); return; }
    data = norm.data;
  } else {
    const err = validateView(view, parsed.data);
    if (err) { sendJson(res, 400, { ok: false, error: err }); return; }
  }
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(topicDir(slug), view + '.json'), JSON.stringify(data, null, 2));
  appendEvent(slug, { type: 'view', slug, view, ts });
  push(slug, 'view:' + view, data);
  sendJson(res, 200, { ok: true, view, lint: lintTopic(topicDir(slug)) });
}

async function handleMessage(req, res, slug, meta, token) {
  if (token !== meta.token) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return; }
  const body = await readBody(req, MESSAGE_LIMIT);
  if (body.tooLarge) { sendJson(res, 413, { ok: false, error: 'too large' }); return; }
  let parsed;
  try { parsed = JSON.parse(body.text); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
  if (!parsed || typeof parsed !== 'object') { sendJson(res, 400, { ok: false, error: 'invalid message' }); return; }
  if (typeof parsed.text !== 'string' || !parsed.text.trim()) { sendJson(res, 400, { ok: false, error: 'text required' }); return; }
  if (parsed.nodeId !== undefined && parsed.nodeId !== null && typeof parsed.nodeId !== 'string') { sendJson(res, 400, { ok: false, error: 'nodeId must be string' }); return; }
  if (parsed.label !== undefined && parsed.label !== null && typeof parsed.label !== 'string') { sendJson(res, 400, { ok: false, error: 'label must be string' }); return; }

  const text = parsed.text.trim();
  const nodeId = parsed.nodeId ?? null;
  const label = parsed.label ?? null;
  const ts = new Date().toISOString();
  const chatFile = path.join(topicDir(slug), 'chat.json');
  let chat;
  try { chat = readChatForWrite(chatFile); } catch { sendJson(res, 500, { ok: false, error: 'chat.json unreadable' }); return; }
  chat.messages.push({ id: 'm' + (chat.messages.length + 1) + '-' + Date.now(), role: 'user', text, nodeId, label, ts });
  fs.writeFileSync(chatFile, JSON.stringify(chat, null, 2));
  appendEvent(slug, { type: 'message', slug, ts, nodeId, label, text });
  push(slug, 'chat', chat);
  sendJson(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, { name: 'discussion-map', pid: process.pid, port: server.address().port });
    return;
  }

  if (req.method === 'GET' && pathname === '/') {
    const cards = listTopics().map((slug) => {
      const meta = topic(slug);
      const unread = unreadCount(slug);
      const updated = updatedAtOf(slug);
      return `<a class="topic" href="/m/${slug}/"><div><div class="title">${escapeHtml(meta.title)}</div><div class="meta"><span class="slug">${slug}</span><span class="updated" data-iso="${escapeHtml(updated)}"></span></div></div><span class="unread unread-${unread}${unread ? ' has' : ''}" data-unread="${unread}">${unread}</span></a>`;
    }).join('\n');
    const body = cards || '<div class="empty"></div>';
    sendHtml(res, 200, `<!doctype html>
<html lang="en" data-theme="light" data-theme-mode="auto">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>discussion-map</title>
<style>
  :root { --bg:#f4f0e8; --ink:#1f2430; --muted:#6b7280; --card:#ffffff; --surface:#fffdf8; --border:#e2d8c8; --border-strong:#cbbfa9; --accent:#0f766e; --soft:#f1e9db; }
  html[data-theme="dark"] {
    --bg:#14171c; --ink:#e6e9ef; --muted:#9aa7b8; --card:#232a34; --surface:#1b2028; --border:#2c3440; --border-strong:#46505e; --accent:#2dd4bf; --soft:#242c36;
  }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--ink); font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,-apple-system,sans-serif; }
  .wrap { max-width:860px; margin:0 auto; padding:36px 20px 56px; }
  header { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; }
  header h1 { margin:0; font-size:26px; font-weight:700; letter-spacing:.01em; }
  header p { margin:6px 0 0; color:var(--muted); font-size:13px; }
  .icon-btn { flex:none; width:30px; height:30px; padding:0; display:inline-flex; align-items:center; justify-content:center; border-radius:8px; border:1px solid var(--border-strong); background:var(--card); color:var(--ink); cursor:pointer; }
  .icon-btn:hover { border-color:var(--accent); }
  .icon-btn:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  #theme-btn svg { display:none; }
  html[data-theme-mode="auto"] #theme-btn .ico-auto,
  html[data-theme-mode="light"] #theme-btn .ico-light,
  html[data-theme-mode="dark"] #theme-btn .ico-dark { display:block; }
  .searchbar { margin-top:16px; }
  .searchbar input { width:100%; padding:8px 12px; border-radius:9px; border:1px solid var(--border-strong); background:var(--card); color:var(--ink); font:inherit; font-size:13px; }
  .searchbar input:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
  .grid { display:grid; gap:12px; margin-top:16px; }
  .topic .chip { font-size:11px; background:var(--soft); border:1px solid var(--border); border-radius:999px; padding:1px 7px; color:var(--muted); }
  .topic { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; padding:16px 18px; background:var(--surface); border:1px solid var(--border-strong); border-radius:12px; box-shadow:0 1px 2px rgba(0,0,0,.05),0 6px 18px rgba(0,0,0,.04); text-decoration:none; color:inherit; transition:border-color .12s; }
  .topic:hover { border-color:var(--accent); }
  .topic .title { font-size:17px; font-weight:700; }
  .topic .meta { margin-top:5px; font-size:12px; color:var(--muted); display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .topic .slug { font-family:ui-monospace,monospace; background:var(--soft); border:1px solid var(--border); border-radius:999px; padding:2px 8px; }
  .topic .unread { flex:none; font-size:12px; font-weight:700; padding:4px 10px; border-radius:999px; background:var(--soft); color:var(--muted); border:1px solid var(--border); }
  .topic .unread.has { background:var(--accent); color:#fff; border-color:var(--accent); }
  .empty { margin-top:24px; padding:28px 20px; background:var(--surface); border:1px dashed var(--border-strong); border-radius:12px; color:var(--muted); font-size:14px; text-align:center; }
  footer { margin-top:28px; color:var(--muted); font-size:12px; }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div><h1>discussion-map</h1><p id="subtitle"></p></div>
      <button id="theme-btn" class="icon-btn" type="button" aria-label="Theme: Auto" title="Theme: Auto">
        <svg class="ico-light" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
        <svg class="ico-dark" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
        <svg class="ico-auto" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none"/></svg>
      </button>
    </header>
    <div class="searchbar"><input id="search" type="search" autocomplete="off"></div>
    <div class="grid">
${body}
    </div>
    <footer id="home-footer"></footer>
  </div>
  <script>
  (function () {
    var I18N = {
      en: { subtitle: 'Open a topic to continue the conversation. Unread badge counts events since Claude last read them.', updated: 'Updated ', empty: 'No topics yet. Ask Claude to open a discussion map.', footer: 'discussion-map skill · MIT License · local server on 127.0.0.1', unreadAria: '{n} unread events', searchPlaceholder: 'Search topics and entities…', noResults: 'No matching topics or entities.', themeAuto: 'Theme: Auto', themeLight: 'Theme: Light', themeDark: 'Theme: Dark' },
      'zh-TW': { subtitle: '點開主題繼續討論。未讀數是 Claude 上次讀取之後新增的事件。', updated: '更新：', empty: '還沒有主題。請 Claude 開一張討論地圖。', footer: 'discussion-map skill · MIT 授權 · 本機伺服器 127.0.0.1', unreadAria: '{n} 則未讀事件', searchPlaceholder: '搜尋主題與實體…', noResults: '找不到符合的主題或實體。', themeAuto: '主題：自動', themeLight: '主題：日間', themeDark: '主題：夜間' },
      'zh-CN': { subtitle: '点开主题继续讨论。未读数是 Claude 上次读取之后新增的事件。', updated: '更新：', empty: '还没有主题。请 Claude 开一张讨论地图。', footer: 'discussion-map skill · MIT 许可证 · 本地服务器 127.0.0.1', unreadAria: '{n} 条未读事件', searchPlaceholder: '搜索主题与实体…', noResults: '找不到匹配的主题或实体。', themeAuto: '主题：自动', themeLight: '主题：日间', themeDark: '主题：夜间' },
      ja: { subtitle: 'トピックを開いて議論を続けましょう。未読数は Claude が最後に読んでからの新しいイベント数です。', updated: '更新：', empty: 'まだトピックはありません。Claude に議論マップを開いてもらいましょう。', footer: 'discussion-map skill · MIT ライセンス · 127.0.0.1 のローカルサーバー', unreadAria: '{n} 件の未読イベント', searchPlaceholder: 'トピックとエンティティを検索…', noResults: '一致するトピックやエンティティはありません。', themeAuto: 'テーマ：自動', themeLight: 'テーマ：ライト', themeDark: 'テーマ：ダーク' }
    };
    function detectLocale() {
      var langs = [navigator.language || ''].concat(navigator.languages || []).map(function (s) { return String(s).toLowerCase(); });
      for (var i = 0; i < langs.length; i++) {
        var l = langs[i]; if (!l) continue;
        if (l.indexOf('ja') === 0) return 'ja';
        if (l.indexOf('zh-hant') === 0 || l.indexOf('zh-tw') === 0 || l.indexOf('zh-hk') === 0 || l.indexOf('zh-mo') === 0) return 'zh-TW';
        if (l.indexOf('zh') === 0) return 'zh-CN';
        if (l.indexOf('en') === 0) return 'en';
      }
      return 'en';
    }
    var LOCALE = detectLocale();
    var STR = I18N[LOCALE] || I18N.en;
    function T(k) { return STR[k] !== undefined ? STR[k] : I18N.en[k]; }
    document.documentElement.lang = LOCALE === 'zh-TW' ? 'zh-Hant' : LOCALE === 'zh-CN' ? 'zh-Hans' : LOCALE;
    document.getElementById('subtitle').textContent = T('subtitle');
    document.getElementById('home-footer').textContent = T('footer');
    var searchInput = document.getElementById('search');
    searchInput.placeholder = T('searchPlaceholder'); searchInput.setAttribute('aria-label', T('searchPlaceholder'));
    var gridEl = document.querySelector('.grid');
    function mk(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
    function renderSearch(data) {
      gridEl.textContent = '';
      if (!data.topics.length) { gridEl.appendChild(mk('div', 'empty', T('noResults'))); return; }
      data.topics.forEach(function (t) {
        var a = mk('a', 'topic'); a.href = '/m/' + encodeURIComponent(t.slug) + '/';
        var left = mk('div'); left.appendChild(mk('div', 'title', t.title));
        var meta = mk('div', 'meta'); meta.appendChild(mk('span', 'slug', t.slug));
        var iso = t.updatedAt || ''; var dt = new Date(iso);
        meta.appendChild(mk('span', '', isNaN(dt.getTime()) ? iso : T('updated') + dt.toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' })));
        (t.matches || []).filter(function (m) { return m.kind !== 'topic'; }).slice(0, 4).forEach(function (m) {
          meta.appendChild(mk('span', 'chip', m.label + (m.type ? ' · ' + m.type : '') + (m.status ? ' (' + m.status + ')' : '')));
        });
        left.appendChild(meta); a.appendChild(left);
        var n = Number(t.unread) || 0;
        var badge = mk('span', 'unread unread-' + n + (n ? ' has' : ''), String(n));
        badge.setAttribute('aria-label', T('unreadAria').replace('{n}', n)); badge.title = badge.getAttribute('aria-label'); a.appendChild(badge);
        gridEl.appendChild(a);
      });
    }
    var searchTimer = null;
    searchInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        var q = searchInput.value.trim();
        fetch('/search?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(renderSearch).catch(function () {});
      }, 200);
    });
    var updatedEls = document.querySelectorAll('.updated');
    for (var u = 0; u < updatedEls.length; u++) {
      var el = updatedEls[u];
      var iso = el.getAttribute('data-iso');
      var dt = new Date(iso);
      el.textContent = isNaN(dt.getTime()) ? iso : T('updated') + dt.toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
    }
    var unreadEls = document.querySelectorAll('.unread');
    for (var n = 0; n < unreadEls.length; n++) {
      var ue = unreadEls[n];
      var label = T('unreadAria').replace('{n}', ue.getAttribute('data-unread') || ue.textContent.trim());
      ue.setAttribute('aria-label', label); ue.title = label;
    }
    var emptyEl = document.querySelector('.empty');
    if (emptyEl) emptyEl.textContent = T('empty');
    var THEME_KEY = 'discussion-map:theme';
    var THEME_MODES = ['auto', 'light', 'dark'];
    var themeMode = 'auto';
    try { var v = localStorage.getItem(THEME_KEY); if (THEME_MODES.indexOf(v) !== -1) themeMode = v; } catch (e) {}
    var themeBtn = document.getElementById('theme-btn');
    var themeMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    function applyTheme() {
      var dark = themeMode === 'dark' || (themeMode === 'auto' && themeMQ && themeMQ.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.documentElement.dataset.themeMode = themeMode;
      var label = T(themeMode === 'auto' ? 'themeAuto' : themeMode === 'light' ? 'themeLight' : 'themeDark');
      themeBtn.setAttribute('aria-label', label); themeBtn.title = label;
    }
    if (themeMQ && themeMQ.addEventListener) themeMQ.addEventListener('change', applyTheme);
    themeBtn.addEventListener('click', function () {
      themeMode = THEME_MODES[(THEME_MODES.indexOf(themeMode) + 1) % THEME_MODES.length];
      try { localStorage.setItem(THEME_KEY, themeMode); } catch (e) {}
      applyTheme();
    });
    applyTheme();
  })();
  </script>
</body>
</html>`);
    return;
  }

  if (req.method === 'GET' && pathname === '/search') {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const topics = [];
    for (const slug of listTopics()) {
      const meta = topic(slug);
      const matches = [];
      if (!q || meta.title.toLowerCase().includes(q) || slug.includes(q)) matches.push({ kind: 'topic', label: meta.title });
      if (q) {
        for (const [id, e] of Object.entries(readEntities(slug).entities || {})) {
          const hay = [id, e.label, e.type, e.status, e.owner].filter(Boolean).join(' ').toLowerCase();
          if (hay.includes(q)) matches.push({ kind: 'entity', id, label: e.label || id, type: e.type || '', status: e.status || '' });
        }
        for (const n of collectNodes(topicDir(slug))) {
          if (n.label && n.label.toLowerCase().includes(q)) matches.push({ kind: 'node', view: n.view, nodeId: n.nodeId, label: n.label });
        }
      }
      if (!q || matches.length) topics.push({ slug, title: meta.title, updatedAt: updatedAtOf(slug), unread: unreadCount(slug), matches: matches.slice(0, 12) });
    }
    sendJson(res, 200, { query: q, topics });
    return;
  }

  const pub = pathname.match(/^\/m\/([^/]+)\/(events|submit|message|entity|link|lint|view)$/);
  if (pub) {
    const slug = pub[1];
    const action = pub[2];
    if (!SLUG_RE.test(slug)) { sendText(res, 400, 'bad slug'); return; }
    const meta = topic(slug);
    if (!meta) { sendText(res, 404, 'not found'); return; }
    if (action === 'events' && req.method === 'GET') { handleSse(req, res, slug, meta); return; }
    if (action === 'submit' && req.method === 'POST') {
      try { await handleSubmit(req, res, slug, meta, url.searchParams.get('t')); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      return;
    }
    if (action === 'message' && req.method === 'POST') {
      try { await handleMessage(req, res, slug, meta, url.searchParams.get('t')); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      return;
    }
    if (action === 'entity' && req.method === 'POST') {
      try { await handleEntity(req, res, slug, meta, url.searchParams.get('t')); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      return;
    }
    if (action === 'link' && req.method === 'POST') {
      try { await handleLink(req, res, slug, meta, url.searchParams.get('t')); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      return;
    }
    if (action === 'lint' && req.method === 'GET') {
      sendJson(res, 200, lintTopic(topicDir(slug)));
      return;
    }
    if (action === 'view' && req.method === 'POST') {
      try { await handleView(req, res, slug, meta, url.searchParams.get('t')); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      return;
    }
    sendText(res, 404, 'not found');
    return;
  }

  const m = pathname.match(/^\/m\/([^/]+)\/(?:(index\.html|data\.json|chat\.json|entities\.json|links\.json|flow\.json|arch\.json|roadmap\.json|erd\.json|flow\.html|arch\.html|roadmap\.html|erd\.html|trace\.html))?$/);
  if (req.method === 'GET' && m) {
    const slug = m[1];
    const file = m[2] || 'index.html';
    if (!SLUG_RE.test(slug)) { sendText(res, 400, 'bad slug'); return; }
    if (!topic(slug)) { sendText(res, 404, 'not found'); return; }
    const dir = path.join(root, slug);
    if (file === 'chat.json') {
      try {
        const text = fs.readFileSync(path.join(dir, 'chat.json'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(text);
      } catch {
        sendJson(res, 200, { messages: [] });
      }
      return;
    }
    if (file === 'entities.json') { sendJson(res, 200, readEntities(slug)); return; }
    if (file === 'links.json') { sendJson(res, 200, readLinks(slug)); return; }
    if (file.endsWith('.html')) {
      try {
        sendHtml(res, 200, fs.readFileSync(path.join(dir, file), 'utf8'));
      } catch {
        const view = file.replace(/\.html$/, '');
        if (['flow', 'arch', 'roadmap', 'erd', 'trace'].includes(view)) {
          try {
            const tpl = fs.readFileSync(path.join(SERVER_FILE, '..', 'templates', 'viewer.html'), 'utf8')
              .replace(/__SLUG__/g, slug).replace(/__TOKEN__/g, topic(slug).token).replace(/__VIEW__/g, view)
              .replace(/__TITLE__/g, escapeHtml(topic(slug).title));
            sendHtml(res, 200, tpl);
          } catch { sendText(res, 404, 'not found'); }
        } else {
          sendText(res, 404, 'not found');
        }
      }
      return;
    }
    if (file !== 'index.html') {
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(text);
      } catch {
        sendText(res, 404, 'not found');
      }
      return;
    }
    try {
      sendHtml(res, 200, fs.readFileSync(path.join(dir, 'index.html'), 'utf8'));
    } catch {
      sendText(res, 404, 'not found');
    }
    return;
  }

  sendText(res, 404, 'not found');
});

const SERVER_FILE = fileURLToPath(import.meta.url);

async function healthy(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
    if (!r.ok) return null;
    const h = await r.json();
    return h && h.name === 'discussion-map' ? h : null;
  } catch {
    return null;
  }
}

async function ensureServer() {
  if (await healthy(args.port)) {
    console.log(`URL_BASE=http://127.0.0.1:${args.port}`);
    return;
  }
  spawn(process.execPath, [SERVER_FILE, '--root', args.root, '--port', String(args.port)], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await healthy(args.port)) {
      console.log(`URL_BASE=http://127.0.0.1:${args.port}`);
      return;
    }
  }
  console.error('ERROR=failed-to-start');
  process.exit(1);
}

async function stopServer() {
  const stateFile = path.join(root, '.state', 'server.json');
  let state;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { console.log('STATUS=INACTIVE'); return; }
  const h = await healthy(state.port);
  if (!h || h.pid !== state.pid) { fs.rmSync(stateFile, { force: true }); console.log('STATUS=INACTIVE'); return; }
  try {
    process.kill(state.pid, 'SIGTERM');
    fs.rmSync(stateFile, { force: true });
    console.log('STATUS=STOPPED');
  } catch (e) {
    if (e.code === 'ESRCH') { fs.rmSync(stateFile, { force: true }); console.log('STATUS=INACTIVE'); }
    else throw e;
  }
}

if (args.ensure || args.stop) {
  if (args.ensure) await ensureServer();
  else await stopServer();
  process.exit(0);
}

const mtimes = new Map(); // slug -> { data, chat }
setInterval(() => {
  for (const slug of listTopics()) {
    const dir = topicDir(slug);
    for (const [kind, file, event] of [['data', 'data.json', 'update'], ['chat', 'chat.json', 'chat'], ['entities', 'entities.json', 'entities'], ['links', 'links.json', 'links'], ['flow', 'flow.json', 'view:flow'], ['arch', 'arch.json', 'view:arch'], ['roadmap', 'roadmap.json', 'view:roadmap'], ['erd', 'erd.json', 'view:erd']]) {
      let mt = 0;
      try { mt = fs.statSync(path.join(dir, file)).mtimeMs; } catch { mt = 0; }
      const rec = mtimes.get(slug) || {};
      if (!mtimes.has(slug)) mtimes.set(slug, rec);
      if (!(kind in rec)) { rec[kind] = mt; continue; }
      if (mt !== rec[kind]) {
        const obj = readJsonFile(path.join(dir, file), null);
        if (!obj) continue;
        rec[kind] = mt;
        push(slug, event, obj);
      }
    }
  }
}, 400);

server.listen(args.port, '127.0.0.1', () => {
  const port = server.address().port;
  fs.mkdirSync(path.join(root, '.state'), { recursive: true });
  fs.writeFileSync(path.join(root, '.state', 'server.json'), JSON.stringify({ port, pid: process.pid }));
  console.log(`URL_BASE=http://127.0.0.1:${port}`);
});
