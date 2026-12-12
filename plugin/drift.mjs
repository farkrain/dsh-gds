/**
 * Контроль расхождений: документ ↔ код ↔ статус (ТЗ §14.5, П9).
 *
 * Четыре типа, и каждый проверяется по файлам, а не по догадке:
 *
 *   1. plan-sprint     крупная задача (docs/PLAN.md) ↔ эпик (sprint.yaml)
 *   2. sprint-state    план спринта ↔ STATE.md — страница устарела
 *   3. index-fragments индекс GDD ↔ фрагменты на диске — числа и состав
 *   4. doc-code        документ ↔ код — объявленный файл должен существовать
 *   5. status-evidence статус «сделано» ↔ доказательство — запись в журнале
 *
 * Пятый добавлен к четырём из ТЗ §14.5: там сказано «фрагмент ↔ индекс ↔
 * код», а без проверки путей измерение «код» осталось бы непокрытым. Это
 * единственная проверка, которая смотрит наружу документации, и поэтому она
 * намеренно узкая: только пути в обратных кавычках с расширением кода и
 * только во фрагментах со статусом `actual`.
 *
 * Почему именно так: расхождение — это когда два места говорят разное про
 * одно и то же. Если проверять «правильность» одного файла, это не
 * расхождение, а валидация (её делает checkDocs). Здесь сравниваются пары.
 *
 * Что намеренно НЕ проверяется: «соответствует ли код документу по смыслу».
 * Для этого нужно понимать смысл кода, а не сверять строки; имитация такой
 * проверки давала бы ложные срабатывания и подорвала бы доверие к остальным.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Уровни: error мешает работать, warning — повод посмотреть. */
export const LEVELS = ['error', 'warning']

/** Типы расхождений. */
export const DRIFT_KINDS = ['plan-sprint', 'sprint-state', 'index-fragments', 'doc-code', 'status-evidence']

/** Названия типов по-русски — для отчёта. */
export const KIND_TITLES = {
  'plan-sprint': 'план ↔ спринт',
  'sprint-state': 'спринт ↔ STATE',
  'index-fragments': 'индекс ↔ фрагменты',
  'doc-code': 'документ ↔ код',
  'status-evidence': 'статус ↔ доказательство',
}

/** Собирает находку. */
function finding(level, kind, message, where) {
  return { level, kind, title: KIND_TITLES[kind] ?? kind, message, where }
}

// ── 1. план ↔ спринт ─────────────────────────────────────────────────────────

/**
 * Крупная задача и эпик должны сходиться: эпик ссылается на существующую
 * крупную задачу, а крупная задача в работе имеет хотя бы один эпик.
 *
 * Ошибка — ссылка на неизвестную крупную задачу: связь врёт, и по ней
 * нельзя понять, что именно делается.
 */
export function checkPlanSprint(plan, sprint) {
  const findings = []
  const known = new Map()
  for (const item of plan?.items ?? []) known.set(item.id, item)

  const used = new Set()
  for (const epic of sprint?.epics ?? []) {
    const ref = typeof epic.plan === 'string' ? epic.plan.trim() : ''
    if (ref === '') {
      findings.push(
        finding('warning', 'plan-sprint', 'Эпик не ссылается на крупную задачу (поле plan)', epic.id ?? ''),
      )
      continue
    }
    if (!known.has(ref)) {
      findings.push(
        finding('error', 'plan-sprint', `Эпик ссылается на неизвестную крупную задачу: ${ref}`, epic.id ?? ''),
      )
      continue
    }
    used.add(ref)
  }

  for (const item of plan?.items ?? []) {
    if (used.has(item.id)) continue
    if (item.status === 'done' || item.status === 'dropped') continue
    // Крупная задача в работе без эпиков — работа идёт, но не расписана.
    const level = item.status === 'active' ? 'error' : 'warning'
    findings.push(
      finding(level, 'plan-sprint', `Крупная задача «${item.title}» не расписана на эпики`, item.id),
    )
  }

  return findings
}

// ── 2. спринт ↔ STATE ────────────────────────────────────────────────────────

/**
 * `STATE.md` — производная, и она устаревает молча. Это и есть расхождение:
 * страница говорит одно, план — другое, и агент читает страницу первой.
 *
 * Ловится три вещи:
 *   • STATE ссылается на задачу, которой в плане нет;
 *   • «Следующий шаг» указывает на закрытую задачу;
 *   • задача в работе не попала в STATE.
 */
export function checkSprintState(sprint, stateText) {
  const findings = []
  if (typeof stateText !== 'string' || stateText.trim() === '') {
    return [finding('warning', 'sprint-state', 'STATE.md отсутствует или пуст: страницы «где мы» нет', 'STATE.md')]
  }

  const tasks = new Map()
  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        if (typeof task.id === 'string' && task.id !== '') tasks.set(task.id, task)
      }
    }
  }

  // ID задач, упомянутые в STATE: `T-01` и подобные.
  const mentioned = new Set(stateText.match(/\b[A-ZА-Я]{1,4}-\d{1,4}\b/g) ?? [])
  for (const id of mentioned) {
    // Крупные задачи и вопросы — другие пространства имён, их не проверяем.
    if (id.startsWith('PL-') || id.startsWith('В-') || id.startsWith('B-')) continue
    if (id.startsWith('EP-') || id.startsWith('ST-')) continue
    if (!tasks.has(id)) {
      findings.push(
        finding('error', 'sprint-state', `STATE.md упоминает задачу, которой нет в плане: ${id}`, 'STATE.md'),
      )
    }
  }

  // «Следующий шаг» не должен указывать на закрытую задачу.
  const nextMatch = /## Следующий шаг\s*\n+([^\n]+)/.exec(stateText)
  if (nextMatch !== null) {
    const line = nextMatch[1].trim()
    const idMatch = /\b([A-ZА-Я]{1,4}-\d{1,4})\b/.exec(line)
    if (idMatch !== null) {
      const task = tasks.get(idMatch[1])
      if (task !== undefined && (task.status === 'done' || task.status === 'dropped')) {
        findings.push(
          finding(
            'error',
            'sprint-state',
            `STATE.md предлагает следующим шагом закрытую задачу: ${idMatch[1]}`,
            'STATE.md',
          ),
        )
      }
    }
  }

  // Задача в работе должна быть видна на странице.
  for (const [id, task] of tasks) {
    if (task.status !== 'doing') continue
    if (!mentioned.has(id)) {
      findings.push(
        finding('warning', 'sprint-state', `Задача в работе не попала в STATE.md: ${id}`, 'STATE.md'),
      )
    }
  }

  return findings
}

// ── 3. индекс ↔ фрагменты ────────────────────────────────────────────────────

/**
 * Индекс обещает состав, диск его держит. Расхождение — когда числа не сходятся
 * или индекс перечисляет то, чего нет.
 *
 * Число берётся из текста индекса: «8 систем», «систем: 11». Если числа в
 * индексе нет, проверяется только состав — это не хуже, а честнее, чем
 * придумывать ожидаемое значение.
 */
export function checkIndexFragments(docsRoot, indexText, listFragments) {
  const findings = []
  if (typeof indexText !== 'string' || indexText.trim() === '') {
    return [finding('warning', 'index-fragments', 'Индекс GDD отсутствует: нечего сверять', 'INDEX.md')]
  }

  let fragments
  try {
    fragments = listFragments()
  } catch {
    return [finding('warning', 'index-fragments', 'Фрагменты не прочитаны: сверка невозможна', docsRoot)]
  }

  const onDisk = new Set(fragments.map((item) => (typeof item === 'string' ? item : item.file)))
  const inIndex = new Set()
  for (const line of indexText.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const cells = line.split('|').map((part) => part.trim())
    for (const cellText of cells) {
      const match = /^([\w./-]+\.md)$/.exec(cellText)
      if (match !== null) inIndex.add(match[1])
    }
  }

  for (const file of inIndex) {
    if (file === 'INDEX.md' || file === 'GDD.md') continue
    const bare = file.includes('/') ? file : file
    const found = [...onDisk].some((disk) => disk === bare || disk.endsWith(`/${bare}`) || bare.endsWith(`/${disk}`))
    if (!found) {
      findings.push(
        finding('error', 'index-fragments', `Индекс указывает на отсутствующий файл: ${file}`, 'INDEX.md'),
      )
    }
  }

  for (const file of onDisk) {
    const name = file.includes('/') ? file : file
    const listed = [...inIndex].some((entry) => entry === name || entry.endsWith(`/${name}`) || name.endsWith(`/${entry}`))
    if (!listed) {
      findings.push(
        finding('warning', 'index-fragments', `Фрагмент есть на диске, но не указан в индексе: ${file}`, file),
      )
    }
  }

  // Число, обещанное индексом: «8 систем», «11 фрагментов».
  const promises = [
    { word: 'систем', pattern: /(\d+)\s+систем/i, filter: (f) => f.includes('systems/') },
    { word: 'фрагментов', pattern: /(\d+)\s+фрагмент/i, filter: () => true },
  ]
  for (const promise of promises) {
    const match = promise.pattern.exec(indexText)
    if (match === null) continue
    const promised = Number(match[1])
    const actual = [...onDisk].filter(promise.filter).length
    if (promised !== actual) {
      // Формулировка без согласования числительного: «обещает систем: 3»,
      // а не «обещает 3 систем» — второе читается как ошибка в тексте.
      findings.push(
        finding(
          'error',
          'index-fragments',
          `Индекс обещает ${promise.word}: ${promised}, а на диске ${actual}`,
          'INDEX.md',
        ),
      )
    }
  }

  return findings
}

// ── 4. документ ↔ код ────────────────────────────────────────────────────────

/** Расширения, по которым путь считается файлом кода, а не примером. */
const CODE_EXTENSIONS = ['.gd', '.tscn', '.tres', '.cs', '.js', '.mjs', '.ts', '.py', '.gdshader']

/**
 * Документ ссылается на файл кода — файл должен существовать.
 *
 * Проверяются только фрагменты со статусом `actual`: черновик может
 * описывать то, чего ещё нет, и это не расхождение, а план. Пути берутся из
 * обратных кавычек и только с расширением кода — обычный текст в кавычках
 * слишком часто оказывается примером, чтобы его проверять.
 *
 * @param projectRoot корень проекта
 * @param fragments записи `{ file, text }`
 * @param exists проверка существования (подменяется в тестах)
 */
export function checkDocCode(projectRoot, fragments, exists = existsSync) {
  const findings = []
  if (!Array.isArray(fragments)) return findings

  for (const fragment of fragments) {
    const text = String(fragment?.text ?? '')
    const file = String(fragment?.file ?? '')
    if (!/status:\s*actual\b/.test(text)) continue

    const paths = new Set()
    for (const match of text.matchAll(/`([^`\n]+)`/g)) {
      const candidate = match[1].trim()
      if (!candidate.includes('/')) continue
      if (/\s/.test(candidate)) continue
      const lower = candidate.toLowerCase()
      if (!CODE_EXTENSIONS.some((extension) => lower.endsWith(extension))) continue
      paths.add(candidate)
    }

    for (const path of paths) {
      const absolute = join(projectRoot, path)
      if (!exists(absolute)) {
        findings.push(
          finding('error', 'doc-code', `Документ ссылается на несуществующий файл: ${path}`, file),
        )
      }
    }
  }

  return findings
}

// ── 5. статус ↔ доказательство ───────────────────────────────────────────────

/**
 * Задача `done` должна иметь след: запись в журнале с её ID.
 *
 * Это самое слабое из четырёх мест, и это честно: доказательством может быть
 * и тест, и коммит, и скриншот. Здесь проверяется только то, что проверяемо
 * без догадок — упоминание ID в журнале. Отсутствие записи — предупреждение,
 * а не ошибка: журнал ведут не всегда, и превращать это в запрет нельзя.
 */
export function checkStatusEvidence(sprint, journalEntries, journalAvailable) {
  const findings = []
  if (journalAvailable === false) {
    return [
      finding('warning', 'status-evidence', 'Журнала нет: доказательства закрытых задач не проверить', '.agents/journal'),
    ]
  }

  const text = (journalEntries ?? []).map((entry) => `${entry.title ?? ''} ${entry.body ?? ''}`).join('\n')

  for (const epic of sprint?.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        if (task.status !== 'done') continue
        if (typeof task.id !== 'string' || task.id === '') continue
        const pattern = new RegExp(`\\b${task.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
        if (!pattern.test(text)) {
          findings.push(
            finding(
              'warning',
              'status-evidence',
              `Задача закрыта, но в журнале нет записи: ${task.id} ${task.title ?? ''}`.trim(),
              task.id,
            ),
          )
        }
      }
    }
  }

  return findings
}

// ── общий прогон ─────────────────────────────────────────────────────────────

/**
 * Проверяет все четыре типа.
 *
 * Возвращает находки и сводку. `ok` — только когда нет ошибок: предупреждения
 * не мешают работе, иначе проверку быстро перестанут запускать.
 */
export function checkDrift(input) {
  const findings = []
  findings.push(...checkPlanSprint(input.plan, input.sprint))
  findings.push(...checkSprintState(input.sprint, input.stateText))
  if (input.indexText !== undefined || input.listFragments !== undefined) {
    findings.push(
      ...checkIndexFragments(input.docsRoot ?? '', input.indexText ?? '', input.listFragments ?? (() => [])),
    )
  }
  if (input.docFragments !== undefined) {
    findings.push(
      ...checkDocCode(input.projectRoot ?? '', input.docFragments, input.exists ?? existsSync),
    )
  }
  if (input.journalEntries !== undefined || input.journalAvailable !== undefined) {
    findings.push(...checkStatusEvidence(input.sprint, input.journalEntries, input.journalAvailable))
  }

  const errors = findings.filter((item) => item.level === 'error').length
  const byKind = {}
  for (const kind of DRIFT_KINDS) {
    byKind[kind] = findings.filter((item) => item.kind === kind).length
  }

  return {
    ok: errors === 0,
    findings,
    errors,
    warnings: findings.length - errors,
    byKind,
  }
}

/** Читает индекс GDD, если он есть. */
export function readIndexText(docsRoot) {
  const path = join(docsRoot, 'INDEX.md')
  if (!existsSync(path)) return null
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** Собирает журнал по всем направлениям одним списком записей. */
export function readAllJournals(dir, parseJournal) {
  if (!existsSync(dir)) return { ok: false, entries: [] }
  const entries = []
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue
      const text = readFileSync(join(dir, name), 'utf8')
      for (const entry of parseJournal(text)) entries.push(entry)
    }
    return { ok: true, entries }
  } catch {
    return { ok: false, entries }
  }
}

/** Человеческий отчёт: заголовок, находки по типам, итог. */
export function driftReport(result) {
  const lines = []
  if (result.findings.length === 0) {
    lines.push('Расхождений не найдено.')
    return lines.join('\n')
  }

  for (const kind of DRIFT_KINDS) {
    const items = result.findings.filter((item) => item.kind === kind)
    if (items.length === 0) continue
    lines.push(`${KIND_TITLES[kind]}:`)
    for (const item of items) {
      const mark = item.level === 'error' ? 'ОШИБКА' : 'предупр'
      lines.push(`  [${mark}] ${item.where}: ${item.message}`)
    }
    lines.push('')
  }

  lines.push(`Ошибок: ${result.errors}, предупреждений: ${result.warnings}`)
  return lines.join('\n')
}
