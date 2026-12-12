/**
 * Отложенные решения — `docs/DECISIONS-PENDING.md`.
 *
 * Устройство из ТЗ §11.5: три места, где решение видно — начало следующего
 * ответа, этот файл, вкладка «Обзор». Файл здесь источник истины, остальные
 * два читают его.
 *
 * Почему таблицы разбираются, а не берётся JSON: файл читает человек, и он
 * должен оставаться обычным Markdown. Заодно он переживает правку руками —
 * это и есть основной способ правки.
 *
 * Разбор намеренно терпимый: колонки ищутся по имени, лишние игнорируются,
 * отсутствующий ID заменяется номером строки. Таблица, написанная человеком
 * чуть иначе, не должна ломать чтение.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Заголовок раздела с открытыми вопросами. */
const AWAITING_TITLE = '## Ждут ответа'

/** Заголовок раздела с закрытыми. */
const CLOSED_TITLE = '## Закрытые'

/** Как называются колонки в разных вариантах записи. */
const AWAITING_COLUMNS = {
  id: ['id', '№', 'номер', 'код'],
  date: ['дата', 'когда'],
  question: ['вопрос', 'что', 'решение?'],
  options: ['варианты', 'выбор'],
  depends: ['что зависит', 'зависит', 'влияет'],
}

const CLOSED_COLUMNS = {
  id: ['id', '№', 'номер', 'код'],
  date: ['дата', 'когда'],
  question: ['вопрос', 'что'],
  decision: ['решение', 'ответ', 'итог'],
}

/** Пустой документ, если файла нет. */
export function emptyPending() {
  return { awaiting: [], closed: [] }
}

/** Делит строку таблицы на ячейки, не ломаясь на `|` внутри обратных кавычек. */
function splitRow(line) {
  const trimmed = line.trim()
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const withoutTail = inner.endsWith('|') ? inner.slice(0, -1) : inner
  const cells = []
  let current = ''
  let inCode = false
  for (const char of withoutTail) {
    if (char === '`') {
      inCode = !inCode
      current += char
      continue
    }
    if (char === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}

/** Строка-разделитель таблицы: `|---|---|` или `| :-- | --: |`. */
function isSeparator(line) {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  return /^\|?[\s:-]*-[\s:|-]*\|?$/.test(trimmed)
}

/** Индекс колонки по имени; -1, если такой нет. */
function columnIndex(headers, aliases) {
  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i].toLowerCase().replace(/[*_]/g, '').trim()
    if (aliases.includes(header)) return i
  }
  return -1
}

/**
 * Разбирает одну таблицу.
 * Возвращает массив объектов по именам колонок.
 */
export function parseTable(headers, rows, columns) {
  const map = {}
  for (const [key, aliases] of Object.entries(columns)) {
    map[key] = columnIndex(headers, aliases)
  }

  const items = []
  for (const row of rows) {
    const cells = splitRow(row)
    if (cells.every((cell) => cell === '')) continue

    const item = {}
    for (const [key, index] of Object.entries(map)) {
      item[key] = index === -1 || index >= cells.length ? '' : cells[index]
    }
    // Строка без вопроса — не запись, а остаток оформления.
    if (item.question === '') continue
    items.push(item)
  }
  return items
}

/**
 * Читает файл отложенных решений.
 * Возвращает `{ ok, awaiting, closed, reason }`. Отсутствие файла — не ошибка:
 * проекта может не быть, а плагин должен работать.
 */
export function readPending(path) {
  if (!existsSync(path)) {
    return { ok: true, ...emptyPending(), reason: 'файла нет' }
  }

  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return {
      ok: false,
      ...emptyPending(),
      reason: `файл не прочитан: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const lines = text.split(/\r?\n/)
  const awaiting = []
  const closed = []

  let section = null
  let headers = null
  let rows = []

  const flush = () => {
    if (section === null || headers === null) return
    const parsed = parseTable(headers, rows, section === 'awaiting' ? AWAITING_COLUMNS : CLOSED_COLUMNS)
    if (section === 'awaiting') awaiting.push(...parsed)
    else closed.push(...parsed)
    headers = null
    rows = []
  }

  for (const line of lines) {
    const trimmed = line.trim()

    if (trimmed.startsWith('#')) {
      flush()
      if (/жд[уё]т ответа/i.test(trimmed)) section = 'awaiting'
      else if (/закрыт/i.test(trimmed)) section = 'closed'
      else section = null
      continue
    }

    if (section === null) continue

    if (trimmed.startsWith('|')) {
      if (headers === null) {
        headers = splitRow(trimmed)
        continue
      }
      if (isSeparator(trimmed)) continue
      rows.push(trimmed)
      continue
    }

    // Пустая строка или текст между таблицами закрывает текущую.
    if (trimmed === '') {
      if (headers !== null) flush()
      continue
    }
    if (headers !== null) flush()
  }
  flush()

  // Нумеруем записи без ID: иначе по ним нельзя дать решение.
  awaiting.forEach((item, index) => {
    if (item.id === '') item.id = `В-${String(index + 1).padStart(2, '0')}`
  })

  return { ok: true, awaiting, closed, reason: '' }
}

/** Экранирует ячейку таблицы. */
function cell(value) {
  const text = String(value ?? '').trim()
  if (text === '') return ''
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** Следующий свободный ID вида В-01. */
export function nextId(awaiting, closed) {
  const used = new Set()
  for (const item of [...awaiting, ...closed]) {
    const match = /^В-(\d+)$/.exec(item.id ?? '')
    if (match !== null) used.add(Number(match[1]))
  }
  let number = 1
  while (used.has(number)) number += 1
  return `В-${String(number).padStart(2, '0')}`
}

/** Шапка файла: то, что идёт до первого раздела. */
function preamble(text) {
  if (typeof text !== 'string' || text === '') {
    return [
      '# Отложенные решения',
      '',
      '> Вопросы, которые не блокируют работу. Агент складывает их сюда и продолжает,',
      '> а не ждёт ответа. При следующем вашем появлении — этот список первым.',
      '>',
      '> Формат записи: ID, дата, вопрос, варианты, что зависит.',
      '',
    ].join('\n')
  }
  const index = text.search(/^##\s/m)
  const head = index === -1 ? text : text.slice(0, index)
  const trimmed = head.trimEnd()
  // Ровно один перевод строки: renderPending добавляет свой разделитель,
  // и лишний давал двойную пустую строку перед первым заголовком.
  return trimmed === '' ? '' : `${trimmed}\n`
}

/** Собирает файл из шапки и двух таблиц. */
export function renderPending(data, originalText = '') {
  const awaiting = Array.isArray(data.awaiting) ? data.awaiting : []
  const closed = Array.isArray(data.closed) ? data.closed : []

  const lines = []
  lines.push(preamble(originalText))
  lines.push(AWAITING_TITLE)
  lines.push('')
  lines.push('| ID | Дата | Вопрос | Варианты | Что зависит |')
  lines.push('|---|---|---|---|---|')
  for (const item of awaiting) {
    lines.push(
      `| ${cell(item.id)} | ${cell(item.date)} | ${cell(item.question)} | ${cell(item.options)} | ${cell(item.depends)} |`,
    )
  }
  lines.push('')
  lines.push(CLOSED_TITLE)
  lines.push('')
  lines.push('| ID | Дата | Вопрос | Решение |')
  lines.push('|---|---|---|---|')
  for (const item of closed) {
    lines.push(`| ${cell(item.id)} | ${cell(item.date)} | ${cell(item.question)} | ${cell(item.decision)} |`)
  }
  lines.push('')

  return lines.join('\n')
}

/** Сегодняшняя дата в ISO-виде без времени. */
function today() {
  return new Date().toISOString().slice(0, 10)
}

/**
 * Добавляет отложенный вопрос.
 * Возвращает `{ ok, data, id, reason }`.
 */
export function addPending(path, entry) {
  const question = String(entry.question ?? '').trim()
  if (question === '') return { ok: false, reason: 'нужен текст вопроса' }

  const read = readPending(path)
  if (!read.ok) return { ok: false, reason: read.reason }

  const original = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const id = nextId(read.awaiting, read.closed)
  const data = {
    awaiting: [
      ...read.awaiting,
      {
        id,
        date: entry.date ?? today(),
        question,
        options: entry.options ?? '',
        depends: entry.depends ?? '',
      },
    ],
    closed: read.closed,
  }

  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, renderPending(data, original), 'utf8')
  return { ok: true, data, id }
}

/**
 * Закрывает вопрос: переносит из «ждут» в «закрытые» с решением.
 * Возвращает `{ ok, data, reason }`.
 */
export function closePending(path, id, decision) {
  const wanted = String(id ?? '').trim()
  if (wanted === '') return { ok: false, reason: 'нужен ID вопроса' }

  const read = readPending(path)
  if (!read.ok) return { ok: false, reason: read.reason }

  const index = read.awaiting.findIndex((item) => item.id === wanted)
  if (index === -1) {
    const known = read.awaiting.map((item) => item.id).join(', ')
    return {
      ok: false,
      reason:
        `вопрос не найден: ${wanted}` +
        (known === '' ? '. Открытых вопросов нет.' : `. Открыты: ${known}`),
    }
  }

  const original = readFileSync(path, 'utf8')
  const item = read.awaiting[index]
  const data = {
    awaiting: read.awaiting.filter((_, position) => position !== index),
    closed: [
      ...read.closed,
      {
        id: item.id,
        date: item.date === '' ? today() : item.date,
        question: item.question,
        decision: String(decision ?? '').trim() === '' ? 'решено' : String(decision).trim(),
      },
    ],
  }

  writeFileSync(path, renderPending(data, original), 'utf8')
  return { ok: true, data }
}

/**
 * Короткая сводка для ответа человеку и для вкладки «Обзор».
 * `limit` ограничивает число строк: в ответе нужен обзор, а не весь список.
 */
export function pendingBrief(read, limit = 5) {
  const awaiting = Array.isArray(read.awaiting) ? read.awaiting : []
  if (awaiting.length === 0) return ''
  const lines = [`Ждут решения: ${awaiting.length}`]
  for (const item of awaiting.slice(0, limit)) {
    const depends = item.depends === '' ? '' : ` — держит: ${item.depends}`
    lines.push(`  ${item.id} ${item.question}${depends}`)
  }
  if (awaiting.length > limit) lines.push(`  … и ещё ${awaiting.length - limit}`)
  return lines.join('\n')
}

/** Строка для начала ответа: одна, короткая. */
export function pendingHeadline(read) {
  const awaiting = Array.isArray(read.awaiting) ? read.awaiting : []
  if (awaiting.length === 0) return ''
  const ids = awaiting.map((item) => item.id).join(', ')
  return `Ждут решения: ${awaiting.length} (${ids}) — см. docs/DECISIONS-PENDING.md`
}
