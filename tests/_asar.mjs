/**
 * Чтение установленного DSH из `app.asar` — для тестов.
 *
 * ЗАЧЕМ ОБЩИЙ МОДУЛЬ. Поиск `app.asar` был скопирован в два набора
 * (`settings.mjs` и `preset.mjs`) вместе с путём к конкретной машине. Два
 * экземпляра одного поиска разойдутся: один научится находить установку в
 * новом месте, другой останется со старым путём — и тесты начнут
 * расходиться в ответах на один вопрос.
 *
 * Путь не зашит: сначала `DSH_ASAR`, потом типовые места установки.
 * Возвращается `null`, если ничего не найдено — вызывающий решает, пропустить
 * проверку или упасть.
 */

import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

/** Путь к `app.asar` установленного DSH или `null`. */
export function findAsar() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const local = process.env.LOCALAPPDATA ?? (home === '' ? '' : join(home, 'AppData', 'Local'))
  const programFiles = process.env.ProgramFiles ?? ''

  const candidates = [
    process.env.DSH_ASAR ?? '',
    local === '' ? '' : join(local, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'),
    programFiles === '' ? '' : join(programFiles, 'DeepSeek Harness', 'resources', 'app.asar'),
  ].filter((path) => path !== '' && existsSync(path))

  return candidates.length > 0 ? candidates[0] : null
}

/**
 * Открывает `app.asar` и возвращает функции чтения.
 *
 * Формат asar: 16-байтная шапка, в ней размер заголовка и размер JSON-оглавления;
 * файлы лежат от начала данных плюс их `offset`.
 *
 * @returns `{ read(path), walk(), close() }` или `null`, если архив не найден
 */
export function openAsar() {
  const asar = findAsar()
  if (asar === null) return null

  let fd
  let root
  let base
  try {
    fd = openSync(asar, 'r')
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const headerSize = head.readUInt32LE(4)
    const jsonSize = head.readUInt32LE(12)
    const jsonBuf = Buffer.alloc(jsonSize)
    readSync(fd, jsonBuf, 0, jsonSize, 16)
    root = JSON.parse(jsonBuf.toString('utf8'))
    base = 8 + headerSize
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* уже закрыт */
      }
    }
    return null
  }

  /** Узел оглавления по пути вида `dsh/node_modules/…`. */
  const node = (path) => {
    let current = root
    for (const part of String(path).split('/').filter(Boolean)) {
      current = current.files?.[part]
      if (current === undefined) return null
    }
    return current
  }

  return {
    /** Текст файла или `null`, если это каталог либо файла нет. */
    read(path) {
      const found = node(path)
      if (found === null || found.files !== undefined) return null
      if (found.unpacked || found.offset === undefined) return null
      const buf = Buffer.alloc(found.size)
      readSync(fd, buf, 0, found.size, base + Number(found.offset))
      return buf.toString('utf8')
    },

    /** Обход всего дерева: `visit(узел, путь)`; каталоги тоже посещаются. */
    walk(visit, startPath = '') {
      const walk = (current, path) => {
        visit(current, path)
        if (current.files === undefined) return
        for (const [name, child] of Object.entries(current.files)) {
          walk(child, path === '' ? name : `${path}/${name}`)
        }
      }
      walk(startPath === '' ? root : node(startPath) ?? root, startPath)
    },

    close() {
      try {
        closeSync(fd)
      } catch {
        /* уже закрыт */
      }
    },
  }
}
