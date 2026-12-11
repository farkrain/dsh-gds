/**
 * Документация проекта: фрагменты, сборка, проверка расхождений.
 *
 * Устройство из ТЗ §14:
 *   INDEX.md — роутер, читается всегда первым
 *   concept/, lore/, systems/, balance/ — фрагменты
 *   GDD.md + GDD.pdf — сборка, читает только владелец
 *
 * Правило дробности: лор — крупными блоками (размывается при дроблении),
 * механики — мелкими (агент читает точечно).
 *
 * Почему проверка обязательна: сборка — это ещё и контроль расхождений (ТЗ §14.5).
 * Если индекс говорит «8 систем», а фрагментов 11, это ловится автоматически,
 * а не обнаруживается через месяц.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

/** Допустимые значения `status` во frontmatter (ТЗ §14.3). */
export const STATUSES = ['draft', 'actual', 'frozen']

/** Допустимые значения `kind` во frontmatter (ТЗ §14.3). */
export const KINDS = ['concept', 'lore', 'system', 'balance']

/** Заголовки разделов, которые в сборку не попадают. */
const SERVICE_HEADINGS = [
  /^#+\s*история изменений\s*$/i,
  /^#+\s*changelog\s*$/i,
  /^#+\s*служебн/i,
  /^#+\s*для разработчиков\s*$/i,
]

/**
 * Разбирает frontmatter. Возвращает поля и тело.
 *
 * Поддерживается подмножество YAML, которого достаточно по ТЗ §14.3:
 * скаляры, списки в квадратных скобках и блочные списки через дефис.
 * Полноценный YAML-парсер плагину недоступен — он не должен тянуть зависимости.
 */
export function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { fields: {}, body: text, hasFrontmatter: false }

  const [, head, body] = match
  const fields = {}
  let listKey = null

  for (const rawLine of head.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    if (line.trim() === '' || line.trim().startsWith('#')) continue

    // Продолжение блочного списка: «  - значение».
    const item = line.match(/^\s*-\s+(.*)$/)
    if (item && listKey !== null) {
      fields[listKey].push(unquote(item[1]))
      continue
    }

    const pair = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)
    if (!pair) continue
    const key = pair[1]
    const value = pair[2].trim()
    listKey = null

    if (value === '') {
      fields[key] = []
      listKey = key
      continue
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim()
      fields[key] = inner === '' ? [] : inner.split(',').map((part) => unquote(part.trim()))
      continue
    }
    fields[key] = unquote(value)
  }

  return { fields, body, hasFrontmatter: true }
}

/** Снимает кавычки и внешние пробелы. */
function unquote(value) {
  const trimmed = String(value).trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Убирает из тела служебные разделы: историю изменений и пометки для
 * разработчиков. Они нужны в репозитории, но не в документе для чтения.
 */
export function stripServiceSections(body) {
  const lines = body.split(/\r?\n/)
  const kept = []
  let skipping = false
  let skipLevel = 0

  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      const level = heading[1].length
      const isService = SERVICE_HEADINGS.some((pattern) => pattern.test(line))
      if (isService) {
        skipping = true
        skipLevel = level
        continue
      }
      // Раздел служебный до заголовка того же или более высокого уровня.
      if (skipping && level <= skipLevel) skipping = false
    }
    if (!skipping) kept.push(line)
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Читает INDEX.md и возвращает упорядоченный список фрагментов.
 *
 * Порядок — порядок строк таблиц. Из каждой строки берётся ячейка, похожая на
 * путь к markdown-файлу; остальные ячейки (ID, название, статус) сохраняются
 * для проверки расхождений.
 */
export function readIndex(docsRoot) {
  const indexPath = join(docsRoot, 'INDEX.md')
  if (!existsSync(indexPath)) {
    return { ok: false, reason: `нет индекса: ${indexPath}` }
  }

  const text = readFileSync(indexPath, 'utf8')
  const entries = []
  let section = ''

  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.*)$/)
    if (heading) {
      section = heading[1].trim()
      continue
    }
    if (!line.trim().startsWith('|')) continue

    const cells = line
      .split('|')
      .map((cell) => cell.trim())
      .filter((cell, index, all) => index > 0 && index < all.length - 1)
    if (cells.length === 0) continue
    // Разделитель шапки: |---|---|
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue

    let file = null
    let fileCell = -1
    for (let i = 0; i < cells.length; i += 1) {
      const match = cells[i].match(/`?([\w./-]+\.md)`?/)
      if (!match) continue
      const candidate = match[1]
      if (candidate === 'INDEX.md' || candidate === 'GDD.md') continue
      file = candidate
      fileCell = i
      break
    }
    if (file === null) continue

    const others = cells.filter((_, index) => index !== fileCell)
    entries.push({
      file,
      section,
      id: others[0] ?? '',
      title: others[1] ?? '',
      status: others[2] ?? '',
    })
  }

  return { ok: true, entries, indexPath }
}

/** Все markdown-фрагменты в каталоге, кроме индекса и сборки. */
export function listFragments(docsRoot) {
  const found = []
  const walk = (dir) => {
    let items
    try {
      items = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      const full = join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      if (!item.name.endsWith('.md')) continue
      const rel = relative(docsRoot, full).split('\\').join('/')
      if (rel === 'INDEX.md' || rel === 'GDD.md') continue
      found.push(rel)
    }
  }
  walk(docsRoot)
  return found.sort()
}

/**
 * Собирает GDD из фрагментов.
 *
 * Frontmatter вырезается, служебные разделы тоже, перелинковка не добавляется —
 * на выходе один непрерывный документ (ТЗ §14.4).
 */
export function buildGdd(docsRoot) {
  const index = readIndex(docsRoot)
  if (!index.ok) return { ok: false, reason: index.reason, missing: [] }

  const parts = []
  const missing = []
  const used = []

  for (const entry of index.entries) {
    const full = join(docsRoot, entry.file)
    if (!existsSync(full)) {
      missing.push(entry.file)
      continue
    }
    const raw = readFileSync(full, 'utf8')
    const { body } = parseFrontmatter(raw)
    const cleaned = stripServiceSections(body)
    if (cleaned === '') continue
    parts.push(cleaned)
    used.push(entry.file)
  }

  if (parts.length === 0) {
    return { ok: false, reason: 'в индексе нет существующих фрагментов', missing }
  }

  const text = `${parts.join('\n\n---\n\n')}\n`
  return { ok: true, text, count: parts.length, files: used, missing }
}

/**
 * Проверка расхождений.
 *
 * Что ловится (ТЗ §14.5):
 *   • битые ссылки на файлы внутри фрагментов;
 *   • дубли ID между фрагментами;
 *   • фрагменты на диске, которых нет в индексе, и наоборот;
 *   • неверный frontmatter (нет id/title, неизвестные status/kind);
 *   • depends_on на несуществующий ID и циклы в графе;
 *   • дубли файлов в индексе.
 *
 * Возвращает список находок с уровнем: `error` ломает сборку, `warning` — нет.
 */
export function checkDocs(docsRoot) {
  const findings = []
  const add = (level, code, message, where) => findings.push({ level, code, message, where })

  const index = readIndex(docsRoot)
  if (!index.ok) {
    add('error', 'no-index', index.reason, 'INDEX.md')
    return { ok: false, findings, stats: {} }
  }

  // Дубли файлов в индексе.
  const seenFiles = new Map()
  for (const entry of index.entries) {
    if (seenFiles.has(entry.file)) {
      add('error', 'duplicate-file', `Файл указан в индексе дважды: ${entry.file}`, 'INDEX.md')
    }
    seenFiles.set(entry.file, entry)
  }

  // Фрагменты на диске против индекса.
  const onDisk = listFragments(docsRoot)
  const indexed = new Set(index.entries.map((entry) => entry.file))
  for (const file of onDisk) {
    if (!indexed.has(file)) {
      add('warning', 'orphan-fragment', `Фрагмент есть на диске, но не указан в индексе: ${file}`, file)
    }
  }
  for (const entry of index.entries) {
    if (!onDisk.includes(entry.file)) {
      add('error', 'missing-fragment', `Индекс указывает на отсутствующий файл: ${entry.file}`, 'INDEX.md')
    }
  }

  // Frontmatter и ID.
  const ids = new Map()
  const depends = new Map()
  for (const entry of index.entries) {
    const full = join(docsRoot, entry.file)
    if (!existsSync(full)) continue
    const raw = readFileSync(full, 'utf8')
    const { fields, hasFrontmatter } = parseFrontmatter(raw)

    if (!hasFrontmatter) {
      add('warning', 'no-frontmatter', 'Нет frontmatter: нечем связать с индексом и графом', entry.file)
      continue
    }
    if (!fields.id) {
      add('error', 'no-id', 'Во frontmatter нет id', entry.file)
    } else {
      if (ids.has(fields.id)) {
        add(
          'error',
          'duplicate-id',
          `ID ${fields.id} уже занят файлом ${ids.get(fields.id)}`,
          entry.file,
        )
      } else {
        ids.set(fields.id, entry.file)
      }
    }
    if (!fields.title) {
      add('warning', 'no-title', 'Во frontmatter нет title', entry.file)
    }
    if (fields.status !== undefined && !STATUSES.includes(fields.status)) {
      add(
        'warning',
        'bad-status',
        `Неизвестный status "${fields.status}", допустимо: ${STATUSES.join(', ')}`,
        entry.file,
      )
    }
    if (fields.kind !== undefined && !KINDS.includes(fields.kind)) {
      add(
        'warning',
        'bad-kind',
        `Неизвестный kind "${fields.kind}", допустимо: ${KINDS.join(', ')}`,
        entry.file,
      )
    }
    // Расхождение ID в индексе и во фрагменте.
    if (fields.id && entry.id && !entry.id.includes('`') && fields.id !== entry.id) {
      add(
        'warning',
        'id-mismatch',
        `ID в индексе (${entry.id}) не совпадает с frontmatter (${fields.id})`,
        entry.file,
      )
    }
    if (Array.isArray(fields.depends_on) && fields.depends_on.length > 0) {
      depends.set(entry.file, fields.depends_on)
    }

    // Битые относительные ссылки внутри фрагмента.
    const links = raw.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)
    for (const link of links) {
      const target = link[1]
      if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue
      const clean = target.split('#')[0]
      if (clean === '') continue
      const resolved = resolve(dirname(full), clean)
      if (!existsSync(resolved)) {
        add('error', 'broken-link', `Ссылка на отсутствующий файл: ${target}`, entry.file)
      }
    }
  }

  // depends_on на несуществующие ID.
  for (const [file, list] of depends) {
    for (const target of list) {
      if (!ids.has(target)) {
        add('error', 'unknown-dependency', `depends_on ссылается на неизвестный ID: ${target}`, file)
      }
    }
  }

  // Циклы в графе зависимостей: обход в глубину с отметками.
  const byId = new Map()
  for (const [id, file] of ids) byId.set(id, file)
  const color = new Map()
  const visit = (file, trail) => {
    if (color.get(file) === 'done') return
    if (color.get(file) === 'open') {
      add('error', 'dependency-cycle', `Цикл в depends_on: ${[...trail, file].join(' → ')}`, file)
      return
    }
    color.set(file, 'open')
    for (const id of depends.get(file) ?? []) {
      const target = byId.get(id)
      if (target !== undefined) visit(target, [...trail, file])
    }
    color.set(file, 'done')
  }
  for (const file of depends.keys()) visit(file, [])

  const errors = findings.filter((item) => item.level === 'error').length
  const warnings = findings.filter((item) => item.level === 'warning').length

  return {
    ok: errors === 0,
    findings,
    stats: {
      indexed: index.entries.length,
      onDisk: onDisk.length,
      ids: ids.size,
      errors,
      warnings,
    },
  }
}

/**
 * Переводит markdown в HTML для печати в PDF.
 *
 * Поддерживается то, что реально встречается в проектных документах:
 * заголовки, абзацы, списки, таблицы, блоки кода, цитаты, горизонтальные
 * линии, жирный/курсив, инлайн-код и ссылки. Полный CommonMark не нужен и
 * потянул бы зависимость.
 */
export function markdownToHtml(markdown) {
  const escape = (text) =>
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')

  const inline = (text) =>
    escape(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')

  const lines = markdown.split(/\r?\n/)
  const out = []
  let paragraph = []
  let listType = null
  let inCode = false
  let codeLines = []
  let tableLines = []

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    out.push(`<p>${inline(paragraph.join(' '))}</p>`)
    paragraph = []
  }
  const flushList = () => {
    if (listType === null) return
    out.push(`</${listType}>`)
    listType = null
  }
  const flushTable = () => {
    if (tableLines.length === 0) return
    const rows = tableLines
      .filter((line) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(line) || !line.includes('-'))
      .map((line) =>
        line
          .replace(/^\s*\|/, '')
          .replace(/\|\s*$/, '')
          .split('|')
          .map((cell) => cell.trim()),
      )
    if (rows.length === 0) {
      tableLines = []
      return
    }
    const [head, ...body] = rows
    const headHtml = `<thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead>`
    const bodyHtml = body
      .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`)
      .join('')
    out.push(`<table>${headHtml}<tbody>${bodyHtml}</tbody></table>`)
    tableLines = []
  }
  const flushAll = () => {
    flushParagraph()
    flushList()
    flushTable()
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        out.push(`<pre><code>${escape(codeLines.join('\n'))}</code></pre>`)
        codeLines = []
        inCode = false
      } else {
        flushAll()
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeLines.push(line)
      continue
    }

    if (line.trim().startsWith('|')) {
      flushParagraph()
      flushList()
      tableLines.push(line)
      continue
    }
    if (tableLines.length > 0) flushTable()

    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      flushAll()
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushAll()
      out.push('<hr>')
      continue
    }

    const quote = line.match(/^>\s?(.*)$/)
    if (quote) {
      flushParagraph()
      flushList()
      out.push(`<blockquote>${inline(quote[1])}</blockquote>`)
      continue
    }

    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/)
    if (ordered) {
      flushParagraph()
      if (listType !== 'ol') {
        flushList()
        out.push('<ol>')
        listType = 'ol'
      }
      out.push(`<li>${inline(ordered[1])}</li>`)
      continue
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/)
    if (bullet) {
      flushParagraph()
      if (listType !== 'ul') {
        flushList()
        out.push('<ul>')
        listType = 'ul'
      }
      out.push(`<li>${inline(bullet[1])}</li>`)
      continue
    }

    if (line.trim() === '') {
      flushParagraph()
      flushList()
      continue
    }

    paragraph.push(line.trim())
  }

  if (inCode && codeLines.length > 0) {
    out.push(`<pre><code>${escape(codeLines.join('\n'))}</code></pre>`)
  }
  flushAll()

  return out.join('\n')
}

/** Обёртка HTML для печати: поля, шрифт с кириллицей, разрывы страниц. */
export function wrapHtml(title, bodyHtml) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${title.replace(/[<>&]/g, '')}</title>
<style>
  @page { size: A4; margin: 18mm 16mm 18mm 16mm; }
  body { font-family: "Segoe UI", "PT Sans", Arial, sans-serif; font-size: 10.5pt; line-height: 1.55; color: #1a1a1a; }
  h1 { font-size: 20pt; margin: 0 0 12pt; border-bottom: 2px solid #333; padding-bottom: 6pt; }
  h2 { font-size: 15pt; margin: 18pt 0 8pt; page-break-after: avoid; }
  h3 { font-size: 12.5pt; margin: 14pt 0 6pt; page-break-after: avoid; }
  h4, h5, h6 { font-size: 11pt; margin: 10pt 0 4pt; page-break-after: avoid; }
  p { margin: 0 0 8pt; text-align: justify; }
  ul, ol { margin: 0 0 8pt; padding-left: 20pt; }
  li { margin: 0 0 3pt; }
  table { border-collapse: collapse; width: 100%; margin: 0 0 10pt; font-size: 9.5pt; page-break-inside: avoid; }
  th, td { border: 1px solid #bbb; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #f0f0f0; }
  code { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; background: #f4f4f4; padding: 1pt 3pt; }
  pre { background: #f4f4f4; padding: 8pt; overflow: auto; page-break-inside: avoid; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 0 0 8pt; padding-left: 10pt; border-left: 3px solid #ccc; color: #444; }
  hr { border: none; border-top: 1px solid #ccc; margin: 14pt 0; }
  a { color: #0b57d0; text-decoration: none; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>
`
}

/** Собирает HTML документа из markdown и заголовка. */
export function renderDocument(title, markdown) {
  return wrapHtml(title, markdownToHtml(markdown))
}

export { basename, statSync }
