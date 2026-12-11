import fs from 'node:fs';

const asar = 'C:\\Users\\fark\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar';
const fd = fs.openSync(asar, 'r');
const head = Buffer.alloc(16);
fs.readSync(fd, head, 0, 16, 0);
const headerSize = head.readUInt32LE(4);
const jsonSize = head.readUInt32LE(12);
const jsonBuf = Buffer.alloc(jsonSize);
fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
const root = JSON.parse(jsonBuf.toString('utf8'));
const base = 8 + headerSize;

function get(p) {
  let node = root;
  for (const part of p.split('/').filter(Boolean)) {
    node = node.files?.[part];
    if (!node) return null;
  }
  return node;
}
function readFile(p) {
  const n = get(p);
  if (!n || n.files) return null;
  const buf = Buffer.alloc(n.size);
  fs.readSync(fd, buf, 0, n.size, base + Number(n.offset));
  return buf.toString('utf8');
}

const target = process.argv[2];
const pat = new RegExp(process.argv[3] ?? 'restrict', 'g');
const text = readFile(target);
if (!text) { console.log('not found:', target); process.exit(1); }
console.log('chars:', text.length);
const lines = text.split('\n');
let shown = 0;
for (let i = 0; i < lines.length && shown < 25; i++) {
  if (pat.test(lines[i])) { console.log(`${i + 1}: ${lines[i].slice(0, 220)}`); shown++; }
  pat.lastIndex = 0;
}
