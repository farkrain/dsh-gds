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

function walk(node, path, out, pattern) {
  if (node.files) {
    for (const [k, v] of Object.entries(node.files)) walk(v, path + '/' + k, out, pattern);
  } else {
    if (pattern.test(path)) out.push(path);
  }
}
const out = [];
walk(root, '', out, new RegExp(process.argv[2]));
console.log(out.slice(0, 40).join('\n'));
console.log('--- total', out.length);
