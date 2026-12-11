/**
 * Извлекает поддерево из app.asar в каталог назначения.
 *
 * Зачем: часть пакетов (например `yaml`) существует только внутри архива,
 * а для проверки профильного патча нужен тот же парсер, что у загрузчика.
 *
 * Запуск: node tools/asar-extract.mjs <путь-в-asar> <каталог-назначения>
 */

import fs from 'node:fs'
import path from 'node:path'

const asar = 'C:\\Users\\fark\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar'
const [prefix, dest] = process.argv.slice(2)
if (!prefix || !dest) {
  console.error('usage: node tools/asar-extract.mjs <asar-path> <dest-dir>')
  process.exit(1)
}

const fd = fs.openSync(asar, 'r')
const head = Buffer.alloc(16)
fs.readSync(fd, head, 0, 16, 0)
const headerSize = head.readUInt32LE(4)
const jsonSize = head.readUInt32LE(12)
const jsonBuf = Buffer.alloc(jsonSize)
fs.readSync(fd, jsonBuf, 0, jsonSize, 16)
const root = JSON.parse(jsonBuf.toString('utf8'))
const base = 8 + headerSize

function get(p) {
  let node = root
  for (const part of p.split('/').filter(Boolean)) {
    node = node.files?.[part]
    if (!node) return null
  }
  return node
}

const start = get(prefix)
if (!start) {
  console.error('not found in asar:', prefix)
  process.exit(1)
}

let written = 0
let bytes = 0

function write(node, relPath) {
  if (node.files) {
    for (const [key, child] of Object.entries(node.files)) {
      write(child, relPath === '' ? key : `${relPath}/${key}`)
    }
    return
  }
  const target = path.join(dest, relPath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const buf = Buffer.alloc(node.size)
  fs.readSync(fd, buf, 0, node.size, base + Number(node.offset))
  fs.writeFileSync(target, buf)
  written += 1
  bytes += node.size
}

write(start, '')
console.log(`extracted ${written} files, ${bytes} bytes -> ${dest}`)
