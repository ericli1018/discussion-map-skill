import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER = path.resolve('skills/discussion-map/server.mjs');

async function startServer(root) {
  const child = spawn(process.execPath, [SERVER, '--root', root, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/URL_BASE=(http:\/\/127\.0\.0\.1:\d+)/);
      if (m) resolve(m[1]);
    });
    child.on('exit', (code) => reject(new Error('server exited ' + code + ': ' + buf)));
  });
  return { child, url };
}

function makeTopic(root, slug, meta, data, events = [], cursor = null) {
  const dir = path.join(root, slug);
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
  fs.writeFileSync(path.join(dir, 'state', 'events.log'), events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''));
  if (cursor) fs.writeFileSync(path.join(dir, 'state', 'cursor.json'), JSON.stringify(cursor));
  return dir;
}

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dm-test-')); }

test('health and home page list topics with unread count', async () => {
  const root = tmpRoot();
  makeTopic(root, 'alpha', { slug: 'alpha', title: 'Alpha <topic>', sessionId: 's1', token: 'tokA' },
    { title: 'Alpha <topic>', updatedAt: '2026-12-22T10:00:00Z', tree: { id: 'r', label: 'Alpha', children: [] } },
    [{ type: 'submit' }, { type: 'message' }], { lastIndex: 1 });
  makeTopic(root, 'beta', { slug: 'beta', title: 'Beta', sessionId: 's2', token: 'tokB' },
    { title: 'Beta', updatedAt: '2026-12-22T11:00:00Z', tree: { id: 'r', label: 'Beta', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const h = await fetch(url + '/health').then((r) => r.json());
    assert.equal(h.name, 'discussion-map');
    assert.equal(typeof h.pid, 'number');
    const home = await fetch(url + '/');
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /\/m\/alpha\//);
    assert.match(html, /\/m\/beta\//);
    assert.match(html, /Alpha &lt;topic&gt;/);
    assert.match(html, /unread-1/);
    assert.match(html, /unread-0/);
  } finally { child.kill(); }
});

test('topic static files, missing chat defaults, and bad slug / unknown topic', async () => {
  const root = tmpRoot();
  makeTopic(root, 'alpha', { slug: 'alpha', title: 'Alpha', sessionId: 's1', token: 'tokA' },
    { title: 'Alpha', updatedAt: 'x', tree: { id: 'r', label: 'Alpha', children: [] } });
  fs.writeFileSync(path.join(root, 'alpha', 'index.html'), '<!doctype html><title>Alpha</title>');
  const { child, url } = await startServer(root);
  try {
    assert.equal((await fetch(url + '/m/alpha/data.json')).status, 200);
    assert.equal((await fetch(url + '/m/alpha/')).status, 200);
    assert.deepEqual(await fetch(url + '/m/alpha/chat.json').then((r) => r.json()), { messages: [] });
    assert.equal((await fetch(url + '/m/ghost/')).status, 404);
    assert.equal((await fetch(url + '/m/Bad_Slug/')).status, 400);
    assert.equal((await fetch(url + '/m/..%2Fetc/')).status, 400);
  } finally { child.kill(); }
});

const ENVELOPE = (tree) => ({ skill: 'discussion-map', kind: 'discussion-map-tree', data: tree, version: 1 });

test('submit writes data.json and events for topic A only; rejects bad token and bad input', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'old', children: [] } });
  const bDir = makeTopic(root, 'b', { slug: 'b', title: 'B', sessionId: 's2', token: 'tokB' },
    { title: 'B', updatedAt: 'x', tree: { id: 'r', label: 'B', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const tree = { id: 'r', label: 'new root', children: [{ id: 'c1', label: 'child' }] };
    const res = await fetch(url + '/m/a/submit?t=tokA', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ENVELOPE(tree)) });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(aDir, 'data.json'), 'utf8')).tree.label, 'new root');
    const aEvents = fs.readFileSync(path.join(aDir, 'state', 'events.log'), 'utf8').trim().split('\n');
    assert.equal(aEvents.length, 1);
    assert.equal(JSON.parse(aEvents[0]).type, 'submit');
    assert.equal(fs.readFileSync(path.join(bDir, 'data.json'), 'utf8'), JSON.stringify({ title: 'B', updatedAt: 'x', tree: { id: 'r', label: 'B', children: [] } }));
    assert.equal(fs.readFileSync(path.join(bDir, 'state', 'events.log'), 'utf8'), '');

    assert.equal((await fetch(url + '/m/a/submit?t=tokB', { method: 'POST', body: JSON.stringify(ENVELOPE(tree)) })).status, 403);
    assert.equal((await fetch(url + '/m/a/submit', { method: 'POST', body: JSON.stringify(ENVELOPE(tree)) })).status, 403);
    assert.equal((await fetch(url + '/m/a/submit?t=tokA', { method: 'POST', body: '{bad json' })).status, 400);
    assert.equal((await fetch(url + '/m/a/submit?t=tokA', { method: 'POST', body: JSON.stringify({ data: { label: '' } }) })).status, 400);
    const big = JSON.stringify({ data: { label: 'x', note: 'a'.repeat(300000) } });
    assert.equal((await fetch(url + '/m/a/submit?t=tokA', { method: 'POST', body: big })).status, 413);
    assert.equal(fs.readFileSync(path.join(aDir, 'state', 'events.log'), 'utf8').trim().split('\n').length, 1);
  } finally { child.kill(); }
});

test('message appends chat.json with node context and rejects invalid input', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const res = await fetch(url + '/m/a/message?t=tokA', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi', nodeId: 'c1', label: 'Child' }) });
    assert.equal(res.status, 200);
    const chat = JSON.parse(fs.readFileSync(path.join(aDir, 'chat.json'), 'utf8'));
    assert.equal(chat.messages.length, 1);
    assert.equal(chat.messages[0].role, 'user');
    assert.equal(chat.messages[0].nodeId, 'c1');
    assert.equal(chat.messages[0].label, 'Child');
    const ev = JSON.parse(fs.readFileSync(path.join(aDir, 'state', 'events.log'), 'utf8').trim());
    assert.equal(ev.type, 'message');
    assert.equal(ev.nodeId, 'c1');
    assert.equal(ev.label, 'Child');
    assert.equal((await fetch(url + '/m/a/message?t=tokA', { method: 'POST', body: JSON.stringify({ text: '   ' }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/message?t=tokA', { method: 'POST', body: JSON.stringify({ text: 'x', nodeId: 5 }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/message?t=tokA', { method: 'POST', body: JSON.stringify({ text: 'x', pad: 'a'.repeat(9000) }) })).status, 413);
    assert.equal((await fetch(url + '/m/a/message?t=bad', { method: 'POST', body: JSON.stringify({ text: 'x' }) })).status, 403);
    const res2 = await fetch(url + '/m/a/message?t=tokA', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'no context', nodeId: null, label: null }) });
    assert.equal(res2.status, 200);
    const chat2 = JSON.parse(fs.readFileSync(path.join(aDir, 'chat.json'), 'utf8'));
    assert.equal(chat2.messages.length, 2);
    assert.equal(chat2.messages[1].nodeId, null);
    assert.equal(chat2.messages[1].label, null);
  } finally { child.kill(); }
});

test('SSE events are isolated per topic slug', async () => {
  const root = tmpRoot();
  makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  makeTopic(root, 'b', { slug: 'b', title: 'B', sessionId: 's2', token: 'tokB' }, { title: 'B', updatedAt: 'x', tree: { id: 'r', label: 'B', children: [] } });
  const { child, url } = await startServer(root);
  const open = async (slug) => {
    const ac = new AbortController();
    const res = await fetch(url + `/m/${slug}/events`, { signal: ac.signal });
    const reader = res.body.getReader();
    let text = '';
    const pump = (async () => { try { while (true) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); } } catch {} })();
    return { ac, get text() { return text; }, pump };
  };
  try {
    const a = await open('a'); const b = await open('b');
    await new Promise((r) => setTimeout(r, 200));
    await fetch(url + '/m/a/message?t=tokA', { method: 'POST', body: JSON.stringify({ text: 'ONLY_A' }) });
    await new Promise((r) => setTimeout(r, 900));
    assert.match(a.text, /event: chat/);
    assert.match(a.text, /ONLY_A/);
    assert.doesNotMatch(b.text, /ONLY_A/);
    a.ac.abort(); b.ac.abort();
  } finally { child.kill(); }
});

test('watch-events prints new event lines with MAP EVENT prefix', async () => {
  const root = tmpRoot();
  const dir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const log = path.join(dir, 'state', 'events.log');
  fs.writeFileSync(log, JSON.stringify({ type: 'old' }) + '\n');
  const watcher = spawn(process.execPath, [path.resolve('skills/discussion-map/watch-events.mjs'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  watcher.stdout.on('data', (d) => { out += d; });
  await new Promise((r) => setTimeout(r, 300));
  fs.appendFileSync(log, JSON.stringify({ type: 'message', text: 'hi' }) + '\n');
  await new Promise((r) => setTimeout(r, 900));
  watcher.kill();
  assert.equal(out.trim(), 'MAP EVENT ' + JSON.stringify({ type: 'message', text: 'hi' }));
});

test('message with unreadable chat.json returns 500 and leaves files untouched', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  fs.writeFileSync(path.join(aDir, 'chat.json'), '{broken');
  const { child, url } = await startServer(root);
  try {
    const res = await fetch(url + '/m/a/message?t=tokA', { method: 'POST', body: JSON.stringify({ text: 'hi' }) });
    assert.equal(res.status, 500);
    assert.equal(fs.readFileSync(path.join(aDir, 'chat.json'), 'utf8'), '{broken');
    assert.equal(fs.readFileSync(path.join(aDir, 'state', 'events.log'), 'utf8'), '');
  } finally { child.kill(); }
});

test('SSE poller retries when an intermediate data.json write is invalid JSON', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'old', children: [] } });
  const dataFile = path.join(aDir, 'data.json');
  const { child, url } = await startServer(root);
  const ac = new AbortController();
  const res = await fetch(url + '/m/a/events', { signal: ac.signal });
  const reader = res.body.getReader();
  let text = '';
  (async () => { try { while (true) { const { value, done } = await reader.read(); if (done) break; text += new TextDecoder().decode(value); } } catch {} })();
  try {
    await new Promise((r) => setTimeout(r, 600));
    const fixedMtime = new Date(1700000000000);
    fs.writeFileSync(dataFile, '{broken');
    fs.utimesSync(dataFile, fixedMtime, fixedMtime);
    await new Promise((r) => setTimeout(r, 900));
    fs.writeFileSync(dataFile, JSON.stringify({ title: 'A', updatedAt: 'y', tree: { id: 'r', label: 'recovered', children: [] } }));
    fs.utimesSync(dataFile, fixedMtime, fixedMtime);
    await new Promise((r) => setTimeout(r, 900));
    ac.abort();
    assert.match(text, /recovered/);
  } finally { ac.abort(); child.kill(); }
});

test('entity POST creates and updates entities; validates type, status, token', async () => {
  const root = tmpRoot();
  makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const created = await fetch(url + '/m/a/entity?t=tokA', { method: 'POST', body: JSON.stringify({ label: 'Auth Service', type: 'service', note: 'handles login' }) });
    assert.equal(created.status, 200);
    const { id } = await created.json();
    assert.match(id, /^e-[0-9a-f]{8}$/);
    let doc = await fetch(url + '/m/a/entities.json').then((r) => r.json());
    assert.equal(doc.entities[id].label, 'Auth Service');
    assert.equal(doc.entities[id].type, 'service');
    const updated = await fetch(url + '/m/a/entity?t=tokA', { method: 'POST', body: JSON.stringify({ id, label: 'Auth Service v2', status: 'decided', owner: 'team-a' }) });
    assert.equal(updated.status, 200);
    doc = await fetch(url + '/m/a/entities.json').then((r) => r.json());
    assert.equal(doc.entities[id].label, 'Auth Service v2');
    assert.equal(doc.entities[id].type, 'service');
    assert.equal(doc.entities[id].status, 'decided');
    assert.equal(doc.entities[id].owner, 'team-a');
    assert.equal((await fetch(url + '/m/a/entity?t=bad', { method: 'POST', body: JSON.stringify({ label: 'x' }) })).status, 403);
    assert.equal((await fetch(url + '/m/a/entity?t=tokA', { method: 'POST', body: JSON.stringify({ label: 'x', type: 'nope' }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/entity?t=tokA', { method: 'POST', body: JSON.stringify({ label: 'x', status: 'nope' }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/entity?t=tokA', { method: 'POST', body: JSON.stringify({ label: '   ' }) })).status, 400);
    const ev = fs.readFileSync(path.join(root, 'a', 'state', 'events.log'), 'utf8').trim().split('\n');
    assert.equal(ev.length, 2);
    assert.equal(JSON.parse(ev[0]).type, 'entity');
  } finally { child.kill(); }
});

test('link POST validates relation/views/token and lint reports consistency issues', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [{ id: 'auth', label: 'Auth', entity: 'e_auth' }] } });
  fs.writeFileSync(path.join(aDir, 'entities.json'), JSON.stringify({ entities: {
    e_auth: { label: 'Auth', type: 'service' },
    e_req: { label: 'Must login', type: 'requirement' },
    e_orphan: { label: 'Pick DB', type: 'decision', status: 'pending' },
  } }));
  fs.writeFileSync(path.join(aDir, 'links.json'), JSON.stringify({ links: [
    { id: 'l1', from: { view: 'mind', node: 'auth' }, to: { view: 'flow', node: 'missing' }, relation: 'related' },
    { id: 'l2', from: { view: 'mind', node: 'ghost' }, to: { view: 'arch', node: 'x' }, relation: 'whatever' },
  ] }));
  const { child, url } = await startServer(root);
  try {
    const ok = await fetch(url + '/m/a/link?t=tokA', { method: 'POST', body: JSON.stringify({ from: { view: 'mind', node: 'auth' }, to: { view: 'arch', node: 'svc' }, relation: 'implements' }) });
    assert.equal(ok.status, 200);
    const { id } = await ok.json();
    assert.match(id, /^l-[0-9a-f]{8}$/);
    const links = await fetch(url + '/m/a/links.json').then((r) => r.json());
    assert.equal(links.links.length, 3);
    assert.equal(links.links[2].relation, 'implements');
    assert.equal((await fetch(url + '/m/a/link?t=bad', { method: 'POST', body: JSON.stringify({ from: { view: 'mind', node: 'auth' }, to: { view: 'arch', node: 'svc' }, relation: 'related' }) })).status, 403);
    assert.equal((await fetch(url + '/m/a/link?t=tokA', { method: 'POST', body: JSON.stringify({ from: { view: 'mind', node: 'auth' }, to: { view: 'arch', node: 'svc' }, relation: 'not-a-relation' }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/link?t=tokA', { method: 'POST', body: JSON.stringify({ from: { view: 'nope', node: 'auth' }, to: { view: 'arch', node: 'svc' }, relation: 'related' }) })).status, 400);

    const lint = await fetch(url + '/m/a/lint').then((r) => r.json());
    const codes = lint.issues.map((i) => i.code);
    assert.equal(lint.ok, false);
    assert.ok(codes.includes('dangling-link'));
    assert.ok(codes.includes('unknown-relation'));
    assert.ok(codes.includes('trace-gap'));
    assert.ok(codes.includes('orphan-entity'));
    assert.ok(codes.includes('open-decision'));
    assert.equal(lint.summary.requirementsTotal, 1);
    assert.equal(lint.summary.requirementsCovered, 0);
    assert.equal(lint.summary.openDecisions, 1);
  } finally { child.kill(); }
});

test('lint returns ok for a clean topic with covered requirement', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' },
    { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [{ id: 'auth', label: 'Auth', entity: 'e_auth' }] } });
  fs.writeFileSync(path.join(aDir, 'arch.json'), JSON.stringify({ nodes: [{ id: 'svc', label: 'Auth Service', entity: 'e_auth', kind: 'service' }], edges: [] }));
  fs.writeFileSync(path.join(aDir, 'flow.json'), JSON.stringify({ nodes: [{ id: 'req1', label: 'Login Requirement', entity: 'e_req', kind: 'process' }], edges: [] }));
  fs.writeFileSync(path.join(aDir, 'entities.json'), JSON.stringify({ entities: {
    e_auth: { label: 'Auth', type: 'service' },
    e_req: { label: 'Must login', type: 'requirement', status: 'decided' },
  } }));
  fs.writeFileSync(path.join(aDir, 'links.json'), JSON.stringify({ links: [
    { id: 'l1', from: { view: 'flow', node: 'req1' }, to: { view: 'arch', node: 'svc' }, relation: 'implements' },
  ] }));
  const { child, url } = await startServer(root);
  try {
    const lint = await fetch(url + '/m/a/lint').then((r) => r.json());
    assert.equal(lint.ok, true, JSON.stringify(lint.issues));
    assert.equal(lint.summary.requirementsCovered, 1);
    assert.equal(lint.summary.requirementsTotal, 1);
  } finally { child.kill(); }
});

test('built-in viewer templates are served for flow/arch/roadmap/erd/trace; unknown html is 404', async () => {
  const root = tmpRoot();
  makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    for (const view of ['flow', 'arch', 'roadmap', 'erd', 'trace']) {
      const res = await fetch(url + '/m/a/' + view + '.html');
      assert.equal(res.status, 200, view);
      const html = await res.text();
      assert.match(html, new RegExp("var SLUG = 'a';"));
      assert.match(html, new RegExp("var VIEW = '" + view + "';"));
    }
    assert.equal((await fetch(url + '/m/a/nope.html')).status, 404);
  } finally { child.kill(); }
});

test('search finds topics by title, node label and entity fields across topics', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'alpha', { slug: 'alpha', title: 'Alpha Platform', sessionId: 's1', token: 'tokA' },
    { title: 'Alpha Platform', updatedAt: 'x', tree: { id: 'r', label: 'Alpha', children: [{ id: 'auth', label: 'Auth Service' }] } });
  fs.writeFileSync(path.join(aDir, 'entities.json'), JSON.stringify({ entities: { e_auth: { label: 'Auth Service', type: 'service', owner: 'team-a' } } }));
  makeTopic(root, 'beta', { slug: 'beta', title: 'Beta', sessionId: 's2', token: 'tokB' }, { title: 'Beta', updatedAt: 'x', tree: { id: 'r', label: 'Beta', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const all = await fetch(url + '/search?q=').then((r) => r.json());
    assert.equal(all.topics.length, 2);
    const auth = await fetch(url + '/search?q=AUTH').then((r) => r.json());
    assert.equal(auth.topics.length, 1);
    assert.equal(auth.topics[0].slug, 'alpha');
    const kinds = auth.topics[0].matches.map((m) => m.kind);
    assert.ok(kinds.includes('entity'));
    assert.ok(kinds.includes('node'));
    const owner = await fetch(url + '/search?q=team-a').then((r) => r.json());
    assert.equal(owner.topics[0].matches[0].id, 'e_auth');
    const none = await fetch(url + '/search?q=zzzznope').then((r) => r.json());
    assert.equal(none.topics.length, 0);
  } finally { child.kill(); }
});

test('POST /view saves validated flow and arch data; rejects bad schema and token', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const flow = { title: 'Login', nodes: [{ id: 's', kind: 'start', label: 'Start' }, { id: 'd', kind: 'decision', label: 'OK?' }], edges: [{ from: 's', to: 'd' }, { from: 'd', to: 's', label: 'no' }] };
    const r1 = await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: flow }) });
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.ok, true);
    const savedFlow = JSON.parse(fs.readFileSync(path.join(aDir, 'flow.json'), 'utf8'));
    assert.equal(savedFlow.flows.length, 1);
    assert.equal(savedFlow.flows[0].id, 'default');
    assert.deepEqual(savedFlow.flows[0].nodes, flow.nodes);
    const arch = { nodes: [{ id: 'svc', kind: 'service', label: 'Svc' }], edges: [], groups: [{ id: 'g', label: 'GCP', members: ['svc'] }] };
    const r2 = await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'arch', data: arch }) });
    assert.equal(r2.status, 200);
    assert.equal((await fetch(url + '/m/a/view?t=bad', { method: 'POST', body: JSON.stringify({ view: 'flow', data: flow }) })).status, 403);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'nope', data: {} }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: { nodes: [{ id: 'x', label: 'X', kind: 'bogus' }], edges: [] } }) })).status, 400);
    const archCustom = { kinds: [{ id: 'cache', label: 'Cache' }, 'gateway'], nodes: [{ id: 'c', kind: 'cache', label: 'Redis' }, { id: 'g', kind: 'gateway', label: 'GW' }], edges: [] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'arch', data: archCustom }) })).status, 200);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'arch', data: { kinds: [{ id: 'bad kind' }], nodes: [], edges: [] } }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'arch', data: { kinds: [{ id: 'cache' }, { id: 'cache' }], nodes: [], edges: [] } }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'arch', data: { nodes: [{ id: 'x', label: 'X', kind: 'cache' }], edges: [] } }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: { nodes: [{ id: 'x', label: 'X' }], edges: [{ from: 'x', to: 'missing' }] } }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'erd', data: { tables: [{ id: 't' }] } }) })).status, 400);
    assert.equal((await fetch(url + '/m/a/flow.html')).status, 200);
    assert.equal(fs.readFileSync(path.join(aDir, 'state', 'events.log'), 'utf8').trim().split('\n').length, 3);
  } finally { child.kill(); }
});

test('flow view supports multiple anchored flows and rejects duplicate ids / bad anchors', async () => {
  const root = tmpRoot();
  const aDir = makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const doc = { flows: [
      { id: 'f-login', title: 'Login', anchor: { view: 'mind', node: 'auth' }, nodes: [{ id: 'auth', label: 'Auth', kind: 'start' }, { id: 'ok', label: 'OK', kind: 'process' }], edges: [{ from: 'auth', to: 'ok' }] },
      { id: 'f-refresh', title: 'Refresh', anchor: { view: 'mind', node: 'auth' }, nodes: [{ id: 'auth', label: 'Auth', kind: 'start' }], edges: [] },
    ] };
    const r = await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: doc }) });
    assert.equal(r.status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(aDir, 'flow.json'), 'utf8'));
    assert.equal(saved.flows.length, 2);
    assert.equal(saved.flows[0].anchor.node, 'auth');
    assert.equal(saved.flows[1].id, 'f-refresh');
    const customFlow = { kinds: [{ id: 'retry', label: 'Retry' }], flows: [{ id: 'f-c', title: 'C', anchor: null, nodes: [{ id: 'a', label: 'A', kind: 'retry' }], edges: [] }] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: customFlow }) })).status, 200);
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: { flows: [{ id: 'f-x', title: 'X', anchor: null, nodes: [{ id: 'a', label: 'A', kind: 'retry' }], edges: [] }] } }) })).status, 400);
    const dup = { flows: [doc.flows[0], doc.flows[0]] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: dup }) })).status, 400);
    const badAnchor = { flows: [{ id: 'f1', title: 'x', anchor: { view: 'nope', node: 'auth' }, nodes: [], edges: [] }] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: badAnchor }) })).status, 400);
  } finally { child.kill(); }
});

test('flow view accepts flows with anchor null (legacy normalized) and rejects malformed anchor', async () => {
  const root = tmpRoot();
  makeTopic(root, 'a', { slug: 'a', title: 'A', sessionId: 's1', token: 'tokA' }, { title: 'A', updatedAt: 'x', tree: { id: 'r', label: 'A', children: [] } });
  const { child, url } = await startServer(root);
  try {
    const doc = { title: 'F', flows: [{ id: 'default', title: 'F', anchor: null, nodes: [{ id: 'n1', label: 'N1', kind: 'process' }], edges: [] }] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: doc }) })).status, 200);
    const bad = { flows: [{ id: 'f1', title: 'x', anchor: 'mind:auth', nodes: [], edges: [] }] };
    assert.equal((await fetch(url + '/m/a/view?t=tokA', { method: 'POST', body: JSON.stringify({ view: 'flow', data: bad }) })).status, 400);
  } finally { child.kill(); }
});
