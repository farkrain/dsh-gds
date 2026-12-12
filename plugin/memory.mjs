/**
 * Память проекта: план крупных задач, `STATE.md`, журнал.
 *
 * Два уровня, и они не дублируют друг друга:
 *
 *   docs/PLAN.md          крупные задачи: «управление в бою», «реплики НПС»,
 *                         «UI», «экран боя». Что и зачем, без шагов.
 *   production/sprint.yaml пошаговая реализация этих задач: эпик → сторис →
 *                         задача. Эпик ссылается на крупную задачу полем
 *                         `plan: PL-01`.
 *
 * Связь живёт в одном месте — в sprint.yaml. В PLAN.md не перечисляются
 * эпики: иначе связь пришлось бы править в двух файлах, и они разъедутся.
 *
 * `STATE.md` не пишется руками — он собирается из этих трёх источников.
 * Руками его правят только в разделе «Что в работе»: это единственное, чего
 * нет в файлах.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** Допустимые статусы крупной задачи. */
export const PLAN_STATUSES = ['planned', 'active', 'done', 'paused', 'dropped']

/** Бюджет `STATE.md`: одна страница, ~1.5 тыс. токенов. */
export const STATE_BUDGET = 4000

/** Пустой план крупных задач. */
export function emptyPlan() {
  return { items: [] }
}

// ── PLAN.md ──────────────────────────────────────────────────────────────────

/** Колонки таблицы крупных задач и их возможные названия. */
const PLAN_COLUMNS = {
  id: ['id', '№', 'номер', 'код'],
  title: ['задача', 'крупная задача', 'название', 'что'],
  why: ['зачем', 'цель', 'смысл', 'зачем это'],
  status: ['статус', 'status', 'состояние'],
  note: ['заметка', 'примечание', 'заметки'],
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

/** Строка-разделитель таблицы. */
function isSeparator(line) {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  return /^\|?[\s:-]*-[\s:|-]*\|?$/.test(trimmed)
}

/** Индекс колонки по имени; -1, если нет. */
function columnIndex(headers, aliases) {
  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i].toLowerCase().replace(/[*_`]/g, '').trim()
    if (aliases.includes(header)) return i
  }
  return -1
}

/**
 * Читает `PLAN.md` — крупные задачи.
 *
 * Берётся первая таблица, в которой есть колонка «задача». Записи без ID
 * получают номер: по нему эпик ссылается на крупную задачу.
 */
export function parsePlan(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const items = []
  let headers = null
  let rows = []

  const flush = () => {
    if (headers === null) return
    const map = {}
    for (const [key, aliases] of Object.entries(PLAN_COLUMNS)) {
      map[key] = columnIndex(headers, aliases)
    }
    if (map.title === -1) {
      headers = null
      rows = []
      return
    }

    for (const row of rows) {
      const cells = splitRow(row)
      if (cells.every((cell) => cell === '')) continue
      const pick = (index) => (index === -1 || index >= cells.length ? '' : cells[index])
      const title = pick(map.title)
      if (title === '') continue
      const status = pick(map.status).toLowerCase()
      items.push({
        id: pick(map.id),
        title,
        why: pick(map.why),
        status: PLAN_STATUSES.includes(status) ? status : 'planned',
        note: pick(map.note),
      })
    }
    headers = null
    rows = []
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('|')) {
      if (headers === null) {
        headers = splitRow(trimmed)
        continue
      }
      if (isSeparator(trimmed)) continue
      rows.push(trimmed)
      continue
    }
    if (headers !== null && trimmed === '') flush()
  }
  flush()

  items.forEach((item, index) => {
    if (item.id === '') item.id = `PL-${String(index + 1).padStart(2, '0')}`
  })

  return { items }
}

/** Читает `PLAN.md` с диска. Отсутствие файла — не ошибка. */
export function readPlan(path) {
  if (!existsSync(path)) return { ok: true, ...emptyPlan(), reason: 'файла нет' }
  try {
    return { ok: true, ...parsePlan(readFileSync(path, 'utf8')), reason: '' }
  } catch (error) {
    return {
      ok: false,
      ...emptyPlan(),
      reason: `план не прочитан: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** Экранирует ячейку таблицы. */
function cell(value) {
  const text = String(value ?? '').trim()
  if (text === '') return ''
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** Собирает `PLAN.md` из крупных задач, сохраняя шапку файла. */
export function renderPlan(data, originalText = '') {
  const items = Array.isArray(data.items) ? data.items : []

  let head = [
    '# План работ',
    '',
    '> Крупные задачи: что строим и зачем. Пошаговая реализация каждой —',
    '> в `production/sprint.yaml`; эпик ссылается на крупную задачу полем `plan`.',
    '>',
    '> Статусы: planned | active | done | paused | dropped.',
    '',
  ].join('\n')

  if (typeof originalText === 'string' && originalText !== '') {
    const index = originalText.search(/^##\s/m)
    const prefix = (index === -1 ? originalText : originalText.slice(0, index)).trimEnd()
    if (prefix !== '') head = `${prefix}\n`
  }

  const lines = [head, '## Крупные задачи', '', '| ID | Задача | Зачем | Статус | Заметка |', '|---|---|---|---|---|']
  for (const item of items) {
    lines.push(
      `| ${cell(item.id)} | ${cell(item.title)} | ${cell(item.why)} | ${cell(item.status)} | ${cell(item.note)} |`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

/** Пишет `PLAN.md`. */
export function writePlan(path, data) {
  const original = existsSync(path) ? readFileSync(path, 'utf8') : ''
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, renderPlan(data, original), 'utf8')
  return data
}

/**
 * Сверяет крупные задачи с эпиками.
 *
 * Ошибка — эпик ссылается на неизвестную крупную задачу: тогда связь врёт.
 * Предупреждение — крупная задача без эпиков: она ещё не распланирована,
 * и это нормально, пока статус `planned`.
 */
export function checkPlanLinks(plan, sprint) {
  const findings = []
  const known = new Map()
  for (const item of plan.items ?? []) known.set(item.id, item)

  const used = new Set()
  for (const epic of sprint?.epics ?? []) {
    const ref = typeof epic.plan === 'string' ? epic.plan : ''
    if (ref === '') {
      findings.push({
        level: 'warning',
        code: 'epic-without-plan',
        message: `Эпик не ссылается на крупную задачу (plan)`,
        where: epic.id ?? '',
      })
      continue
    }
    if (!known.has(ref)) {
      findings.push({
        level: 'error',
        code: 'unknown-plan',
        message: `Эпик ссылается на неизвестную крупную задачу: ${ref}`,
        where: epic.id ?? '',
      })
      continue
    }
    used.add(ref)
  }

  for (const item of plan.items ?? []) {
    if (used.has(item.id)) continue
    if (item.status === 'done' || item.status === 'dropped') continue
    findings.push({
      level: 'warning',
      code: 'plan-without-epic',
      message: 'Крупная задача ещё не распланирована (нет эпиков)',
      where: item.id,
    })
  }

  const errors = findings.filter((item) => item.level === 'error').length
  return { ok: errors === 0, findings, errors, warnings: findings.length - errors }
}

// ── журнал ───────────────────────────────────────────────────────────────────

/**
 * Имя файла журнала по направлению.
 *
 * Направление приходит от человека («бой», «интерфейс») — его нельзя
 * подставлять в путь как есть: слэш увёл бы запись в другой каталог.
 */
export function journalFile(dir, direction) {
  const raw = String(direction ?? '').trim() || 'общее'
  const safe = raw
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 60)
  return join(dir, `${safe === '' ? 'общее' : safe}.md`)
}

/** Шапка нового файла журнала. */
function journalHeader(direction) {
  return [
    `# Журнал: ${direction}`,
    '',
    '> Летопись по направлению. Дописывается при закрытии сессии: что сделано,',
    '> чем проверено, что осталось. Сверху — свежее.',
    '',
  ].join('\n')
}

/** Читает журнал направления. */
export function readJournal(dir, direction) {
  const path = journalFile(dir, direction)
  if (!existsSync(path)) return { ok: true, entries: [], path, reason: 'файла нет' }
  try {
    return { ok: true, entries: parseJournal(readFileSync(path, 'utf8')), path, reason: '' }
  } catch (error) {
    return {
      ok: false,
      entries: [],
      path,
      reason: `журнал не прочитан: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** Разбирает журнал на записи: разделы `## <дата> — <заголовок>`. */
export function parseJournal(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const entries = []
  let current = null

  for (const line of lines) {
    const heading = /^##\s+(.+)$/.exec(line)
    if (heading !== null) {
      if (current !== null) entries.push(current)
      const title = heading[1].trim()
      const match = /^(\d{4}-\d{2}-\d{2})\s*[—–-]?\s*(.*)$/.exec(title)
      current = {
        date: match === null ? '' : match[1],
        title: match === null ? title : match[2].trim(),
        body: [],
      }
      continue
    }
    if (current !== null) current.body.push(line)
  }
  if (current !== null) entries.push(current)

  return entries.map((entry) => ({ ...entry, body: entry.body.join('\n').trim() }))
}

/**
 * Дописывает запись в журнал направления.
 *
 * Свежее сверху: при чтении нужны последние записи, а не первая страница
 * истории. Файл создаётся при первой записи.
 */
export function appendJournal(dir, direction, entry) {
  const path = journalFile(dir, direction)
  const title = String(entry.title ?? '').trim()
  if (title === '') return { ok: false, path, reason: 'нужен заголовок записи' }

  const date = entry.date ?? new Date().toISOString().slice(0, 10)
  const body = String(entry.body ?? '').trim()
  const block = [`## ${date} — ${title}`, '', body === '' ? '_без подробностей_' : body, ''].join('\n')

  let text
  if (existsSync(path)) {
    text = readFileSync(path, 'utf8')
    // Вставляем после шапки: всё, что до первого `## `, — заголовок файла.
    const index = text.search(/^##\s/m)
    if (index === -1) {
      const trimmed = text.trimEnd()
      text = `${trimmed === '' ? journalHeader(direction) : `${trimmed}\n`}\n${block}`
    } else {
      const head = text.slice(0, index)
      const rest = text.slice(index)
      text = `${head}${block}${rest}`
    }
  } else {
    mkdirSync(dir, { recursive: true })
    text = `${journalHeader(direction)}\n${block}`
  }

  writeFileSync(path, text, 'utf8')
  return { ok: true, path }
}

/** Список направлений, по которым есть журнал. */
export function listJournals(dir) {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({ direction: basename(name, '.md'), path: join(dir, name) }))
  } catch {
    return []
  }
}

// ── STATE.md ─────────────────────────────────────────────────────────────────

/** Строка задачи в STATE: только ID и название, без подробностей. */
function briefTask(task) {
  return `${task.id} ${task.title}`
}

/**
 * Собирает `STATE.md` — одну страницу «где мы».
 *
 * Источники: крупные задачи, план спринта, отложенные решения, журнал.
 * Ручной раздел один — «Что в работе»: остальное выводится.
 *
 * Бюджет соблюдается обрезкой списков: страница должна оставаться страницей.
 */
export function buildState({ plan, sprint, pending, journals, stage, note, limit = 8 }) {
  const lines = ['# Где мы сейчас', '', '> Собирается автоматически. Руками правится только «Что в работе».', '']

  lines.push('## Этап', '')
  lines.push(stage === undefined || stage === '' ? '_не указан_' : stage)
  lines.push('')

  // «Что в работе» — единственный раздел с ручным текстом. Задачи со
  // статусом doing попадают сюда же автоматически: два раздела про одно и
  // то же («В работе» и «Что в работе») — это ровно та переинициализация,
  // которую надо было убрать.
  const doing = []
  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) if (task.status === 'doing') doing.push(task)
    }
  }
  lines.push('## Что в работе', '')
  if (note !== undefined && note !== '') lines.push(note)
  for (const task of doing.slice(0, limit)) lines.push(`- ${briefTask(task)}`)
  if (note === undefined || note === '') {
    if (doing.length === 0) lines.push('_не указано_')
  }
  lines.push('')

  // Готово на прошлом шаге: закрытые задачи последними по порядку плана.
  const done = []
  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        if (task.status === 'done') done.push(task)
      }
    }
  }
  lines.push('## Что сделано', '')
  if (done.length === 0) lines.push('_пока ничего не закрыто_')
  else {
    for (const task of done.slice(-limit)) lines.push(`- ${briefTask(task)}`)
    if (done.length > limit) lines.push(`- … и ещё ${done.length - limit}`)
  }
  lines.push('')

  const next = []
  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        if (task.status === 'todo') next.push(task)
      }
    }
  }

  lines.push('## Ждёт решения', '')
  const awaiting = pending?.awaiting ?? []
  if (awaiting.length === 0) lines.push('_нет_')
  else {
    lines.push(`Открытых вопросов: ${awaiting.length} — см. \`docs/DECISIONS-PENDING.md\``)
    for (const item of awaiting.slice(0, limit)) lines.push(`- ${item.id} ${item.question}`)
    if (awaiting.length > limit) lines.push(`- … и ещё ${awaiting.length - limit}`)
  }
  lines.push('')

  lines.push('## Заблокировано', '')
  const blockers = (sprint?.blockers ?? []).filter((item) => item?.resolved !== true)
  const blocked = []
  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) if (task.status === 'blocked') blocked.push(task)
    }
  }
  if (blockers.length === 0 && blocked.length === 0) lines.push('_нет_')
  else {
    for (const blocker of blockers.slice(0, limit)) {
      lines.push(`- ${blocker.id ?? '—'} ${blocker.title ?? ''}`)
    }
    for (const task of blocked.slice(0, limit)) lines.push(`- ${briefTask(task)}`)
  }
  lines.push('')

  // Крупные задачи, у которых нет ни одного эпика: видно, что не распланировано.
  const planned = (plan?.items ?? []).filter(
    (item) => item.status !== 'done' && item.status !== 'dropped',
  )
  if (planned.length > 0) {
    lines.push('## Крупные задачи', '')
    for (const item of planned.slice(0, limit)) lines.push(`- [${item.status}] ${item.id} ${item.title}`)
    if (planned.length > limit) lines.push(`- … и ещё ${planned.length - limit}`)
    lines.push('')
  }

  lines.push('## Следующий шаг', '')
  if (next.length > 0) lines.push(briefTask(next[0]))
  else if (awaiting.length > 0) lines.push(`Ждать решения: ${awaiting[0].id}`)
  else lines.push('_все задачи закрыты или план пуст_')
  lines.push('')

  if (Array.isArray(journals) && journals.length > 0) {
    lines.push('## Журнал', '')
    lines.push(`Направлений: ${journals.length} — \`.agents/journal/\``)
    lines.push('')
  }

  const text = lines.join('\n')
  return text.length <= STATE_BUDGET
    ? text
    : `${text.slice(0, STATE_BUDGET - 40).trimEnd()}\n\n…обрезано по бюджету\n`
}

/** Пишет `STATE.md`. */
export function writeState(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
  return text
}

/** Размер файла в символах: для отчёта о бюджете. */
export function stateSize(text) {
  return String(text ?? '').length
}

/**
 * Достаёт содержимое раздела `## <title>` из markdown-текста.
 *
 * Возвращает список непустых строк раздела. Нужен для сводки `STATE.md`:
 * она берёт готовые разделы, а не заново считает то же из плана и спринта.
 * Второй расчёт того же — это уже расхождение через неделю.
 */
export function sectionLines(text, title) {
  const lines = String(text ?? '').split(/\r?\n/)
  const pattern = new RegExp(`^##\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)
  const start = lines.findIndex((line) => pattern.test(line))
  if (start < 0) return []

  const collected = []
  const placeholders = ['_не указано_', '_нет_', '_пока ничего не закрыто_', '_все задачи закрыты или план пуст_']
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^##\s/.test(line)) break
    const trimmed = line.trim()
    if (trimmed === '' || placeholders.includes(trimmed)) continue
    collected.push(trimmed)
  }
  return collected
}

/**
 * Короткая сводка `STATE.md` для промта.
 *
 * ПОЧЕМУ НЕ ВЕСЬ ФАЙЛ. `STATE.md` — до 4000 символов, то есть ~2000 токенов
 * на **каждый** запрос. При цели §19 в ~12 000 токенов это шестая часть
 * бюджета ради страницы, которую агент при нужде прочитает сам. Здесь —
 * несколько строк о том, где мы и что дальше: ~350 символов.
 *
 * Почему из готового файла, а не из плана со спринтом: `STATE.md` уже
 * собирается из них. Считать то же второй раз — значит получить два ответа,
 * которые со временем разойдутся.
 *
 * @param text содержимое `STATE.md`
 * @returns строки сводки; пустой массив, если файла нет или он пуст
 */
export function briefState(text, options = {}) {
  const source = String(text ?? '')
  if (source.trim() === '') return []

  // Снимает маркер списка: `- ждём сервер` → `ждём сервер`. В сводке строка
  // идёт после подписи через двоеточие, и `Заблокировано: - ждём сервер`
  // читается как опечатка.
  const plain = (line) => String(line).replace(/^[-*+]\s+/, '').trim()

  const stage = plain(sectionLines(source, 'Этап')[0] ?? '')
  const doing = sectionLines(source, 'Что в работе').slice(0, 2).map(plain)
  const blocked = sectionLines(source, 'Заблокировано').slice(0, 2).map(plain)
  const next = plain(sectionLines(source, 'Следующий шаг')[0] ?? '')

  // «Ждёт решения»: в разделе первой строкой идёт счётчик
  // («Открытых вопросов: 2 — см. …»), а вопросы — следующими. Счётчик в
  // сводку не годится: он говорит, сколько, а не о чём.
  const pendingLines = sectionLines(source, 'Ждёт решения')
  const pending = pendingLines
    .filter((line) => !/^Открытых вопросов:/i.test(line))
    .slice(0, 1)
    .map(plain)

  const lines = []
  if (stage !== '') lines.push(`Этап: ${stage}`)
  if (doing.length > 0) lines.push(`В работе: ${doing.join('; ')}`)
  if (next !== '') lines.push(`Следующий шаг: ${next}`)
  if (pending.length > 0) lines.push(`Ждёт решения: ${pending[0]}`)
  if (blocked.length > 0) lines.push(`Заблокировано: ${blocked.join('; ')}`)

  // Ограничение по символам, а не по строкам: одна длинная строка стоит
  // дороже трёх коротких.
  const maxChars = options.maxChars ?? 600
  let total = 0
  const kept = []
  for (const line of lines) {
    if (total + line.length > maxChars) break
    kept.push(line)
    total += line.length + 1
  }
  return kept
}

/**
 * Читает ручной раздел «Что в работе» из существующего `STATE.md`.
 *
 * Зачем: это **единственный** раздел, который правит человек. Без чтения
 * пересборка стирала бы его — и человек терял бы то, что написал руками,
 * каждый раз, когда запускает `/state` или закрывает сессию. Собранный файл
 * не должен уничтожать ручной текст, который в нём был.
 *
 * Возвращает пустую строку, если файла нет, раздела нет или в нём заглушка
 * `_не указано_`.
 */
export function readStateNote(text) {
  const source = String(text ?? '')
  if (source === '') return ''

  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => /^##\s+Что в работе\s*$/.test(line))
  if (start < 0) return ''

  const collected = []
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^##\s/.test(line)) break
    collected.push(line)
  }

  // Убираем пустые строки по краям и заглушку: заглушка — не ручной текст.
  while (collected.length > 0 && collected[0].trim() === '') collected.shift()
  while (collected.length > 0 && collected[collected.length - 1].trim() === '') collected.pop()

  const body = collected.join('\n').trim()
  if (body === '' || body === '_не указано_') return ''
  return body
}
