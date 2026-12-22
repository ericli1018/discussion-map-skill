import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER = path.resolve('skills/discussion-map/server.mjs');
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const run = (args, env = {}) => spawnSync(process.execPath, [SERVER, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('--ensure is idempotent, --stop tears down, stale state restarts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-life-'));
  const port = await freePort();
  const env = { DISCUSSION_MAP_PORT: String(port) };
  const first = run(['--ensure', '--root', root], env);
  assert.equal(first.status, 0, first.stderr);
  const line = first.stdout.match(/URL_BASE=(http:\/\/127\.0\.0\.1:\d+)/);
  assert.ok(line);
  const pid1 = (await fetch(line[1] + '/health').then((r) => r.json())).pid;
  const second = run(['--ensure', '--root', root], env);
  assert.equal(second.status, 0);
  const pid2 = (await fetch(line[1] + '/health').then((r) => r.json())).pid;
  assert.equal(pid1, pid2);
  const stop = run(['--stop', '--root', root], env);
  assert.match(stop.stdout, /STATUS=STOPPED/);
  await new Promise((r) => setTimeout(r, 300));
  assert.throws(() => fs.readFileSync(path.join(root, '.state', 'server.json')));
  const dead = run(['--stop', '--root', root], env);
  assert.match(dead.stdout, /STATUS=INACTIVE/);
  fs.writeFileSync(path.join(root, '.state', 'server.json'), JSON.stringify({ port, pid: 999999999 }));
  const again = run(['--ensure', '--root', root], env);
  assert.equal(again.status, 0, again.stderr);
  await fetch(line[1] + '/health'); // server is back (fetch throws otherwise)
  run(['--stop', '--root', root], env);
});

test('--stop treats a stale state file pointing at an unrelated live pid as INACTIVE', async () => {
  const { spawn } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dm-stale-'));
  fs.mkdirSync(path.join(root, '.state'), { recursive: true });
  const port = await freePort();
  const sleeper = spawn('sleep', ['30']);
  fs.writeFileSync(path.join(root, '.state', 'server.json'), JSON.stringify({ port, pid: sleeper.pid }));
  try {
    const res = run(['--stop', '--root', root]);
    assert.match(res.stdout, /STATUS=INACTIVE/);
    await new Promise((r) => setTimeout(r, 200));
    process.kill(sleeper.pid, 0); // still alive
    assert.throws(() => fs.readFileSync(path.join(root, '.state', 'server.json')));
  } finally { sleeper.kill(); }
});
