// Watch a topic's state/events.log and print each new JSONL line as "MAP EVENT <line>".
// Usage: node watch-events.mjs <topicDir>

import fs from 'node:fs';
import path from 'node:path';

const topicDir = process.argv[2];
if (!topicDir) {
  console.error('usage: node watch-events.mjs <topicDir>');
  process.exit(1);
}
const log = path.join(topicDir, 'state', 'events.log');

let pos = 0;
try { pos = fs.statSync(log).size; } catch { pos = 0; }

setInterval(() => {
  let size;
  try { size = fs.statSync(log).size; } catch { return; }
  if (size < pos) pos = 0;
  if (size <= pos) return;
  const fd = fs.openSync(log, 'r');
  const buf = Buffer.alloc(size - pos);
  fs.readSync(fd, buf, 0, buf.length, pos);
  fs.closeSync(fd);
  pos = size;
  for (const line of buf.toString('utf8').split('\n')) {
    if (line.trim()) process.stdout.write('MAP EVENT ' + line + '\n');
  }
}, 400);
