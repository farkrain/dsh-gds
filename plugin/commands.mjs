/**
 * Команды плагина.
 *
 * Команда выполняется в процессе хоста и **не создаёт сообщения модели**:
 * механическая часть делается детерминированно, без расхода токенов. Это и
 * есть «гибрид» из ТЗ: команда делает то, что не требует решений, а модель —
 * то, что требует.
 *
 * Правила реализации:
 *  1. Ни одна команда не бросает: ошибка возвращается как `{ kind: 'error' }`.
 *  2. Команда ничего не удаляет и не перезаписывает без явного указания.
 *  3. Всё, что не найдено в проекте, называется вслух, а не игнорируется.
 */

import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { buildGdd, checkDocs, listFragments, renderDocument } from './docs.mjs'
import { findBrowser, printArguments } from './pdf.mjs'
import { MAX_FILES, SKIP_DIRS } from './scan.mjs'
import {
  allTasks,
  checkGraph,
  describeTask,
  label,
  readRoadmap,
  readyTasks,
  sprintSummary,
  writeRoadmap,
} from './sprint.mjs'
import { addPending, closePending, pendingBrief, readPending } from './pending.mjs'
import {
  appendJournal,
  buildState,
  checkPlanLinks,
  listJournals,
  parseJournal,
  readJournal,
  readPlan,
  readStateNote,
  writeState,
} from './memory.mjs'
import { checkDrift, driftReport, readAllJournals, readIndexText } from './drift.mjs'
import { readLive, toggleGuard, toggleLocalFirst, writeLive, GUARD_TITLES, LIVE_GUARDS } from './live.mjs'
import { TABS, TAB_TITLES, overviewTab, rulesTab, modelsTab, capabilitiesTab } from './dashboard.mjs'
import { readDenialJournal } from './page.mjs'
import { stateFile } from './state.mjs'
import {
  ROLE_TITLES,
  describeRoles,
  ensureServer,
  resolveRoles,
  routeTask,
  serverStatus,
  shouldStopBeforeBuild,
  stopServer,
} from './models.mjs'

/** Число задач в плане. */
function allTaskCount(data) {
  return allTasks(data).length
}

/**
 * Карточка задачи для маршрутизации.
 *
 * В `sprint.yaml` поля карточки лежат прямо у задачи: `title`, `where`,
 * `done`, `excluded`. Их отсутствие — не ошибка плана, а признак, что
 * задача ещё не готова для локальной модели.
 */
export function taskCard(task) {
  return {
    title: typeof task?.title === 'string' ? task.title : '',
    where: typeof task?.where === 'string' ? task.where : '',
    done: typeof task?.done === 'string' ? task.done : '',
    excluded: typeof task?.excluded === 'string' ? task.excluded : '',
  }
}

/** Признаки того, что в каталоге уже есть проект. */
const PROJECT_MARKERS = [
  'package.json',
  'project.godot',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
  'pom.xml',
  'build.gradle',
  '.git',
  'src',
  'server',
]

/** Что создаёт скелет: путь → шаблон или null для каталога. */
const SKELETON = [
  // Карта проекта первой: агент читает AGENTS.md как инструкции сессии, и
  // 3 КБ карты влезают в бюджет промта, в отличие от прежних 61 КБ.
  ['AGENTS.md', 'AGENTS.md'],
  ['docs/SPEC.md', 'docs/SPEC.md'],
  ['docs/PLAN.md', 'docs/PLAN.md'],
  ['docs/DECISIONS-PENDING.md', 'docs/DECISIONS-PENDING.md'],
  ['design/gdd/INDEX.md', 'design/gdd/INDEX.md'],
  ['design/gdd/concept', null],
  ['design/gdd/lore', null],
  ['design/gdd/systems', null],
  ['design/gdd/balance', null],
  ['production/sprint.yaml', 'production/sprint.yaml'],
  ['.agents/journal', null],
  ['.agents/tasks', null],
  ['STATE.md', 'STATE.md'],
]

/**
 * Служебные каталоги другого инструмента: не копируются при импорте.
 *
 * ЗАЧЕМ СПИСОК. Человек может импортировать папку, которая раньше жила на
 * другом каркасе. В ней остаются его служебные каталоги: настройки, кэш,
 * файл инструкций. Копировать их в новый проект незачем — это чужие данные,
 * которые к тому же занимают мегабайты и вытесняют настоящие инструкции из
 * бюджета промта.
 *
 * Почему списком, а не «умным» определением: это известно заранее и не
 * зависит от содержимого.
 */
export const OTHER_TOOL_SERVICE = [
  '.dsh',
  '.claude',
  'CLAUDE.md',
  'DSGS Skill Testing Framework',
  'dsh-src',
  '.dsgs-installed.json',
]

/** Признаки проекта по типу — чтобы отчёт называл вещи своими именами. */
const KIND_MARKERS = [
  ['project.godot', 'Godot'],
  ['go.mod', 'Go'],
  ['package.json', 'Node'],
  ['Cargo.toml', 'Rust'],
  ['pyproject.toml', 'Python'],
]

function result(text) {
  return { kind: 'success', text }
}

function failure(text) {
  return { kind: 'error', text }
}

/**
 * Рабочий каталог сессии. `null` — каталог определить не удалось.
 *
 * Источник — `agent.session.header.cwd`: абсолютный каталог, в котором сессия
 * создана (`dsh-session/src/types.ts:106`). Брать `process.cwd()` нельзя: это
 * каталог процесса DSH, а не проекта, и `/init` создал бы структуру не там.
 * Сервис `workspace` тоже не годится — он может отсутствовать в композиции
 * (в живом процессе это давало `cannot get property "workspace" without inject`).
 *
 * Молчаливого отката нет намеренно: команда, которая пишет файлы, лучше
 * остановится с объяснением, чем создаст структуру в каталоге установки DSH.
 */
export function resolveCwd(invocation) {  const agent = invocation && invocation.agent ? invocation.agent : null
  const header = agent && agent.session && agent.session.header ? agent.session.header : null
  const cwd = header && typeof header.cwd === 'string' ? header.cwd.trim() : ''
  return cwd === '' ? null : cwd
}

/** Текст отказа, когда каталог сессии неизвестен. */
const NO_CWD =
  'Не удалось определить рабочий каталог сессии. Команда пишет файлы, ' +
  'поэтому наугад не выполняется. Откройте проект как рабочую папку и повторите.'

/** Есть ли в каталоге признаки проекта. */
export function detectProject(dir) {
  const found = []
  for (const marker of PROJECT_MARKERS) {
    if (existsSync(join(dir, marker))) found.push(marker)
  }
  return found
}

/** Определяет тип проекта по маркерам. */
export function detectKind(dir) {
  for (const [marker, kind] of KIND_MARKERS) {
    if (existsSync(join(dir, marker))) return kind
  }
  return null
}

/**
 * Разбирает аргументы команды: поддерживает `--from <путь>` и позиционный путь.
 * Возвращает объект, а не бросает на мусоре.
 */
export function parseArgs(rawInput) {
  const text = typeof rawInput === 'string' ? rawInput.trim() : ''
  const out = { from: '', positional: '', flags: [], words: [] }
  const tokens = text.split(/\s+/).filter(Boolean)
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token === '--from' && i + 1 < tokens.length) {
      out.from = tokens[i + 1]
      i += 1
      continue
    }
    if (token.startsWith('--from=')) {
      out.from = token.slice('--from='.length)
      continue
    }
    if (token.startsWith('--')) {
      out.flags.push(token)
      continue
    }
    // Все позиционные слова нужны командам с текстовым аргументом
    // (`/pending add «вопрос»`): одного первого слова там мало.
    out.words.push(token)
    if (out.positional === '') out.positional = token
  }
  return out
}

/** Снимает обрамляющие кавычки: «ёлочки», обычные и одинарные. */
export function stripQuotes(value) {
  const text = String(value ?? '').trim()
  if (text.length < 2) return text
  const pairs = [
    ['«', '»'],
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
  ]
  for (const [open, close] of pairs) {
    if (text.startsWith(open) && text.endsWith(close)) return text.slice(1, -1).trim()
  }
  return text
}

/**
 * План создания скелета: что появится и что уже есть. Ничего не пишет —
 * нужен и для `--check`, и как основа для самой записи.
 */
export function planSkeleton(dir) {
  const create = []
  const skip = []
  for (const [target] of SKELETON) {
    if (existsSync(join(dir, target))) skip.push(target)
    else create.push(target)
  }
  return { create, skip }
}

/**
 * Создаёт скелет в каталоге. Существующие файлы не трогает.
 * Возвращает список созданного и список пропущенного.
 */
export function buildSkeleton(dir, templatesDir) {
  const created = []
  const skipped = []

  for (const [target, template] of SKELETON) {
    const full = join(dir, target)
    if (template === null) {
      if (existsSync(full)) {
        skipped.push(target)
        continue
      }
      mkdirSync(full, { recursive: true })
      created.push(`${target}/`)
      continue
    }
    if (existsSync(full)) {
      skipped.push(target)
      continue
    }
    mkdirSync(dirname(full), { recursive: true })
    const source = join(templatesDir, template)
    try {
      writeFileSync(full, readFileSync(source, 'utf8'), 'utf8')
    } catch {
      writeFileSync(full, '', 'utf8')
    }
    created.push(target)
  }

  return { created, skipped }
}

/**
 * План переезда: что уйдёт в архив, что появится на его месте.
 *
 * Ничего не пишет. Нужен и для `--check`, и как основа для самой миграции.
 * Отдельно от скелета, потому что это разные операции: скелет добавляет
 * недостающее, переезд убирает лишнее.
 */
export function planMigrate(dir) {
  const present = []
  for (const name of OTHER_TOOL_SERVICE) {
    if (existsSync(join(dir, name))) present.push(name)
  }

  // AGENTS.md переезжает, только если это прежняя инструкция, а не карта:
  // карта помечена первой строкой «# Карта проекта», и её трогать нечего.
  const agents = join(dir, 'AGENTS.md')
  let rewriteAgents = false
  if (existsSync(agents)) {
    try {
      const head = readFileSync(agents, 'utf8').slice(0, 200)
      rewriteAgents = !head.includes('# Карта проекта')
    } catch {
      rewriteAgents = true
    }
  }

  return { present, rewriteAgents, archive: archiveName(dir) }
}

/** Имя каталога архива: дата плюс номер, если такой уже занят. */
export function archiveName(dir) {
  const date = new Date().toISOString().slice(0, 10)
  let name = join(dir, '.archive', `dsgs-${date}`)
  let counter = 2
  while (existsSync(name)) {
    name = join(dir, '.archive', `dsgs-${date}-${counter}`)
    counter += 1
  }
  return name
}

/**
 * Переносит служебные каталоги другого инструмента в `.archive/` и кладёт
 * на их место карту проекта.
 *
 * Почему перенос, а не удаление: это история проекта. Решение обратимо, пока
 * файлы лежат рядом; удаление обратимым не бывает.
 */
export function migrateProject(dir, templatesDir) {
  const plan = planMigrate(dir)
  if (plan.present.length === 0 && !plan.rewriteAgents) {
    return { moved: [], created: [], archive: plan.archive, empty: true }
  }

  mkdirSync(plan.archive, { recursive: true })
  const moved = []
  for (const name of plan.present) {
    const from = join(dir, name)
    const to = join(plan.archive, name)
    // Если в архиве уже есть такое имя, добавляем номер: перезапись истории
    // архива недопустима.
    let target = to
    let counter = 2
    while (existsSync(target)) {
      target = `${to}-${counter}`
      counter += 1
    }
    try {
      renameSync(from, target)
      moved.push(`${name} → ${relative(dir, target)}`)
    } catch (error) {
      moved.push(`${name}: не перенесено (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  const created = []
  if (plan.rewriteAgents) {
    const agents = join(dir, 'AGENTS.md')
    const archiveAgents = join(plan.archive, 'AGENTS.md')
    try {
      if (existsSync(agents)) {
        let target = archiveAgents
        let counter = 2
        while (existsSync(target)) {
          target = `${archiveAgents}-${counter}`
          counter += 1
        }
        renameSync(agents, target)
        moved.push(`AGENTS.md → ${relative(dir, target)}`)
      }
      writeFileSync(agents, readFileSync(join(templatesDir, 'AGENTS.md'), 'utf8'), 'utf8')
      created.push('AGENTS.md (карта проекта)')
    } catch {
      /* карта не записалась — отчёт об этом уже в moved */
    }
  }

  return { moved, created, archive: plan.archive, empty: false }
}

/**
 * Копирует проект из другого каталога слиянием: существующие файлы не
 * перезаписываются. Символические ссылки не разыменовываются.
 *
 * Что не копируется:
 *   1. Служебные каталоги другого инструмента — настройки, кэш и файл
 *      инструкций чужого каркаса. В новом проекте они не нужны, а весят
 *      мегабайты.
 *   2. Служебное и сборочное — тот же список, что у сканера. Раньше списки
 *      расходились: сканер честно писал «22 178 файлов», а импорт тащил
 *      `dist/` на 22 ГБ. Два ответа на один вопрос — это ошибка, а не
 *      особенность.
 */
export function importProject(fromDir, toDir, options = {}) {
  const skip = new Set([...SKIP_DIRS, ...OTHER_TOOL_SERVICE, '.archive', '.verify-logs'])
  const limit = options.limit ?? MAX_FILES
  const copied = []
  const kept = []
  let seen = 0
  let truncated = false

  const walk = (relative) => {
    if (truncated) return
    const source = join(fromDir, relative)
    let entries
    try {
      entries = readdirSync(source, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (truncated) return
      if (skip.has(entry.name)) continue
      const rel = relative === '' ? entry.name : `${relative}/${entry.name}`
      const from = join(fromDir, rel)
      const to = join(toDir, rel)

      if (entry.isDirectory()) {
        if (!existsSync(to)) mkdirSync(to, { recursive: true })
        walk(rel)
        continue
      }
      if (!entry.isFile()) continue
      // Предел проверяется до копирования: `seen > limit` пускал на один
      // файл больше, чем обещает имя `limit`.
      if (seen >= limit) {
        truncated = true
        return
      }
      seen += 1
      if (existsSync(to)) {
        kept.push(rel)
        continue
      }
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(from, to)
      copied.push(rel)
    }
  }

  walk('')

  // Скрипты из `tools/` источника — это инструменты прежнего каркаса, а не
  // часть плагина. Свои инструменты плагин берёт из собственного каталога, на
  // эти не опирается ни одна команда. Не выбрасываем: у проекта могут быть и
  // свои полезные скрипты. Но называем в отчёте — иначе они приезжают молча и
  // выглядят частью новой структуры.
  const scripts = copied.filter((rel) => /^tools[\\/]/i.test(rel) && /\.(mjs|js|cjs|ps1|cmd|bat|sh)$/i.test(rel))

  return { copied, kept, truncated, scripts }
}

/**
 * Вызов PowerShell-скрипта с правильной кодировкой вывода.
 *
 * ПОЧЕМУ НЕ ПРОСТО `-File`. PowerShell 5.1 (`powershell.exe`, а не `pwsh`)
 * пишет вывод в консольной кодовой странице — на русской Windows это cp866.
 * Node читает stdout как UTF-8 и получает кракозябры: вместо «Сборка: готово»
 * в отчёте появляется `?+?...`. Это не косметика: `/deploy` пересказывает
 * вывод сборки и выкладки, и по нему человек решает, прошло ли.
 *
 * Проверено на живом прогоне 2026-12-12: тот же скрипт с BOM и с
 * `[Console]::OutputEncoding = UTF8` читается правильно; без установки
 * кодировки — мусор. Скрипты проекта при этом пишутся с BOM, иначе
 * PowerShell 5.1 читает их как ANSI и ломает русский текст ещё на входе.
 *
 * После исправления прямая и обёрнутая формы:
 *   `-File <скрипт>`              → мусор
 *   `-Command "[Console]...; &"`  → читаемый русский
 */
export function powershellScript(scriptPath, extra = []) {
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`
  const parts = [`[Console]::OutputEncoding=[System.Text.Encoding]::UTF8`]
  parts.push(`& ${quote(scriptPath)}${extra.map((arg) => ` ${quote(arg)}`).join('')}`)
  // Код возврата скрипта должен дойти до нас: `exit` внутри `&` завершает
  // обёртку, а если скрипт не вызывал `exit`, берём `$LASTEXITCODE`.
  parts.push('exit $(if ($LASTEXITCODE) { $LASTEXITCODE } else { 0 })')
  return ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', parts.join('; ')]
}

/**
 * Запускает программу и возвращает код и вывод.
 *
 * Два пути, и это намеренно:
 *   1. Сервис `ctx.subprocess` хоста — штатный способ, если он смонтирован.
 *   2. `spawnSync` из node:child_process — плагин живёт в процессе Node, этот
 *      путь доступен всегда.
 *
 * Второй появился после живого прогона: `ctx.subprocess` в композиции может
 * отсутствовать, и тогда PDF молча не собирался («сервис subprocess
 * недоступен»). Команда, которая обещает собрать документ, не должна зависеть
 * от того, смонтирован ли необязательный сервис.
 */
async function runCommand(ctx, argv, cwd, timeoutMs = 600000) {
  const subprocess = ctx && ctx.subprocess ? ctx.subprocess : null
  if (subprocess === null) return runWithChildProcess(argv, cwd, timeoutMs)

  let executable
  try {
    executable = await subprocess.resolveExecutable(argv[0])
  } catch (error) {
    return {
      ok: false,
      reason: `программа "${argv[0]}" не найдена: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const handle = subprocess.spawn({
    argv: [executable, ...argv.slice(1)],
    cwd,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 256 * 1024 },
      stderr: { maxBytes: 256 * 1024 },
    },
    graceMs: 10000,
  })

  const timeout = new Promise((resolveTimeout) => {
    const timer = setTimeout(() => resolveTimeout({ timedOut: true }), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })

  const done = await Promise.race([handle.done, timeout])
  if (done && done.timedOut) {
    try {
      await handle.terminate()
    } catch {
      /* остановка уже идёт */
    }
    return { ok: false, reason: `команда не уложилась в ${Math.round(timeoutMs / 1000)} с` }
  }

  const stdout = handle.collected?.stdout?.readFrom(0) ?? ''
  const stderr = handle.collected?.stderr?.readFrom(0) ?? ''
  const exitCode = done?.exitCode ?? null
  return { ok: exitCode === 0, exitCode, stdout, stderr }
}

/** Обрезает вывод для показа в UI. */
function tail(text, limit = 1200) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.length <= limit) return value
  return `…${value.slice(-limit)}`
}

/**
 * Запасной запуск без сервиса subprocess: прямой вызов из процесса Node.
 * Синхронный, потому что альтернативы вне сервиса нет, а команда и так
 * выполняется в отдельном ходе.
 */
export function runWithChildProcess(argv, cwd, timeoutMs = 600000) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error !== undefined && result.error !== null) {
    const code = result.error.code ?? ''
    const reason =
      code === 'ENOENT'
        ? `программа "${argv[0]}" не найдена`
        : `${result.error.message}${code === '' ? '' : ` (${code})`}`
    return { ok: false, reason, exitCode: null, stdout: '', stderr: '' }
  }
  const exitCode = result.status ?? null
  return {
    ok: exitCode === 0,
    exitCode,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

/**
 * Регистрирует команды.
 *
 * ПОЧЕМУ `/init` ЗДЕСЬ НЕТ.
 * Host-команда выполняется в процессе хоста и не создаёт сообщения модели.
 * Её результат рисуется карточкой в ленте диалога, а лента совершенно пустой
 * сессии показывает приветствие — карточка не появляется вовсе. Клиент
 * показывает уведомление у поля ввода только при ошибке (`runDetached` →
 * `noticeFor`), поэтому успешная команда в пустой сессии невидима.
 *
 * Инициализация нужна именно в пустой папке и новой сессии, то есть ровно там,
 * где команда молчит. Поэтому она сделана скиллом `init` (user-invocable):
 * скилл запускает обычный ход модели, и ответ виден всегда. Скрипт
 * `tools/gds-init.mjs` делает ту же детерминированную работу. Так же устроен
 * штатный dsgs-init.
 *
 * Остальные команды запускаются в сессиях с историей, где карточка видна.
 *
 * ПОЧЕМУ НИ У ОДНОЙ КОМАНДЫ НЕТ `input`.
 * Клиент при объявленном `input` не выполняет команду сразу: он захватывает
 * строку как начало ввода и ждёт аргументы (`if (desc.input !== void 0)
 * return { claim: this.leadingClaim(...) }` в dsh-client-ui-commands).
 * Аргументы при этом и так приходят в `rawInput`, поэтому флаги описаны
 * в описании команды, а `input` не объявлен.
 *
 * @param scoped контекст с сервисом commands
 * @param ctx контекст плагина (для subprocess и лога)
 * @param cfg нормализованная конфигурация
 * @param log логгер
 * @param root каталог плагина (для шаблонов)
 */
export function registerCommands(scoped, ctx, cfg, log, root) {
  const templatesDir = join(root, 'templates')

  /**
   * Флаги команд: что делает каждый.
   *
   * ЗАЧЕМ ОТДЕЛЬНО ОТ ОПИСАНИЯ. Описание команды человек видит в списке
   * рядом с названием. Когда в нём перечислены флаги, строка превращается в
   * 100 символов, которые читают один раз и не запоминают. Поэтому в
   * описании — одна мысль, а флаги показываются по `/имя --help`.
   */
  const FLAGS = {
    gdd: [
      '--check — только проверить, ничего не записывать',
      '--build — собрать полный документ',
    ],
    sprint: [
      '--graph — проверить зависимости между задачами',
      '--all — показать все задачи, включая закрытые',
    ],
    pending: [
      'add «вопрос» — отложить решение и продолжить работу',
      'close В-01 «решение» — закрыть отложенное',
    ],
    state: [
      '--show — показать текущую страницу, не пересобирая',
      '--plan — показать крупные задачи',
    ],
    journal: [
      'add «направление» «что сделано» — записать в журнал',
      'show «направление» — прочитать раздел журнала',
    ],
    drift: ['--fix — не только найти расхождения, но и починить'],
    models: [
      'status — состояние локального сервера',
      'start — поднять сервер, stop — остановить',
    ],
    settings: [
      'rules «ключ» on|off — включить или выключить правило на ходу',
    ],
    deploy: [
      '--no-bump — не поднимать версию',
      '--no-build — не собирать заново',
      '--no-sync — не отправлять на сервер',
    ],
    'session-close': [
      '--no-commit — не делать коммит',
      '--no-deploy — не выкладывать',
      '--no-check — не проверять расхождения',
    ],
  }

  // Собираем имена по факту: лог обязан совпадать с тем, что зарегистрировано.
  const names = []
  const register = (definition) => {
    names.push(definition.name)
    // `--help` перехватывается до обработчика: иначе каждой команде
    // пришлось бы повторять одну и ту же проверку.
    const handler = definition.handler
    const wrapped = (invocation) => {
      const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''
      if (raw === '--help' || raw === '?') {
        const flags = FLAGS[definition.name] ?? []
        const lines = [`/${definition.name} — ${definition.description}`]
        if (flags.length > 0) {
          lines.push('')
          lines.push('Флаги и варианты:')
          for (const flag of flags) lines.push(`  ${flag}`)
        }
        return result(lines.join('\n'))
      }
      return handler(invocation)
    }
    return scoped.commands.register({ ...definition, handler: wrapped })
  }
  const commands = { register }
  /** `/gdd` — проверка расхождений и сборка полного документа. */
  commands.register({
    name: 'gdd',
    description:
      'Собрать документацию и проверить её на расхождения',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const docsRoot = resolve(cwd, cfg.docs.root)

        if (!existsSync(docsRoot)) {
          return failure(
            `Нет каталога документации: ${docsRoot}\n` +
              'Разверните структуру: скилл init или node tools/gds-init.mjs --target <каталог>',
          )
        }

        // Сначала расхождения: собирать документ с битыми ссылками незачем.
        const check = checkDocs(docsRoot)
        const errors = check.findings.filter((item) => item.level === 'error')
        const lines = [
          `Фрагментов в индексе: ${check.stats.indexed ?? 0}`,
          `На диске: ${check.stats.onDisk ?? 0}`,
          `Уникальных ID: ${check.stats.ids ?? 0}`,
        ]

        if (errors.length > 0) {
          lines.push('', `Ошибок: ${errors.length} — сборка невозможна`)
          lines.push(...errors.slice(0, 15).map((item) => `  ${item.where}: ${item.message}`))
          if (errors.length > 15) lines.push(`  … и ещё ${errors.length - 15}`)
          lines.push('', 'Подробный отчёт: node tools/gdd-check.mjs')
          return failure(lines.join('\n'))
        }

        const built = buildGdd(docsRoot)
        if (!built.ok) {
          return failure(`Сборка не выполнена: ${built.reason}\nОжидается ${cfg.docs.index}.`)
        }

        lines.push('', `Собрано фрагментов: ${built.count}`)
        if (built.missing.length > 0) {
          lines.push(`Отсутствуют: ${built.missing.length}`)
          lines.push(...built.missing.map((file) => `  ? ${file}`))
        }

        if (args.flags.includes('--check')) {
          lines.push('', 'Режим проверки: файл не записан.')
          return result(lines.join('\n'))
        }

        const outPath = resolve(cwd, cfg.docs.build)
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, built.text, 'utf8')
        lines.push('', `Записано: ${outPath} (${built.text.length} символов)`)

        if (!cfg.docs.pdf) {
          lines.push('PDF: выключен конфигурацией (docs.pdf: false)')
          return result(lines.join('\n'))
        }

        const browser = findBrowser()
        if (browser === null) {
          lines.push('PDF: браузер не найден (Edge или Chrome) — документ собран только в markdown')
          return result(lines.join('\n'))
        }

        const htmlPath = join(tmpdir(), `gds-gdd-print-${process.pid}.html`)
        const pdfPath = join(dirname(outPath), 'GDD.pdf')
        writeFileSync(htmlPath, renderDocument('GDD', built.text), 'utf8')

        const run = await runCommand(
          ctx,
          [browser, ...printArguments(htmlPath, pdfPath)],
          cwd,
          120000,
        )
        try {
          rmSync(htmlPath, { force: true })
        } catch {
          /* временный файл в системном каталоге — не ошибка сборки */
        }
        if (existsSync(pdfPath)) {
          lines.push(`PDF: ${pdfPath}`)
        } else {
          const detail = (run.stderr || run.stdout || run.reason || '').trim().slice(0, 200)
          lines.push(`PDF: не создан${detail === '' ? '' : ` — ${detail}`}`)
        }

        if (check.findings.length > 0) {
          lines.push('', `Предупреждений: ${check.findings.length}`)
          lines.push(...check.findings.slice(0, 10).map((item) => `  ${item.where}: ${item.message}`))
          if (check.findings.length > 10) lines.push(`  … и ещё ${check.findings.length - 10}`)
        }

        return result(lines.join('\n'))
      } catch (error) {
        return failure(`gdd не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/sprint` — состояние плана работ: сводка, готовые задачи, блокеры, граф. */
  commands.register({
    name: 'sprint',
    description:
      'Показать план работ: сводка, готовые задачи, блокеры',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const path = resolve(cwd, cfg.sprint.file)

        const read = readRoadmap(path)
        if (!read.ok) {
          return failure(
            `${read.reason}\n` +
              `Ожидается ${cfg.sprint.file} с эпиками, сторис и задачами.\n` +
              'Формат: эпик → сторис → задача, поля id/title/status/depends_on.',
          )
        }

        const data = read.data
        const graph = checkGraph(data)

        if (args.flags.includes('--graph')) {
          const lines = [`Задач: ${allTaskCount(data)}`]
          if (graph.findings.length === 0) {
            lines.push('Граф зависимостей корректен.')
          } else {
            for (const item of graph.findings) {
              const mark = item.level === 'error' ? 'ОШИБКА' : 'предупр'
              lines.push(`[${mark}] ${item.where}: ${item.message}`)
            }
            lines.push('', `Ошибок: ${graph.errors}, предупреждений: ${graph.warnings}`)
          }
          return result(lines.join('\n'))
        }

        const summary = sprintSummary(data)
        const lines = [
          `Эпиков: ${summary.epics}, сторис: ${summary.stories}, задач: ${summary.tasks}`,
          `Готово: ${summary.counts.done} (${summary.done}%), в работе: ${summary.counts.doing}, ` +
            `к работе: ${summary.counts.todo}, блокировано: ${summary.counts.blocked}`,
        ]

        // Отложенные решения показываются здесь же: планировщик обязан видеть,
        // что работа стоит не из-за зависимостей, а из-за ожидания ответа.
        const pending = readPending(resolve(cwd, cfg.sprint.pendingFile))
        if (pending.ok && pending.awaiting.length > 0) {
          lines.push('', `Ждут решения: ${pending.awaiting.length}`)
          for (const item of pending.awaiting.slice(0, 5)) {
            const depends = item.depends === '' ? '' : ` — держит: ${item.depends}`
            lines.push(`  ${label(item.id, item.question)}${depends}`)
          }
        }

        if (summary.blockers.length > 0) {
          lines.push('', `Блокеры: ${summary.blockers.length}`)
          for (const blocker of summary.blockers) {
            const blocks = Array.isArray(blocker.blocks) ? blocker.blocks.join(', ') : ''
            lines.push(`  ${label(blocker.id ?? '—', blocker.title ?? '')}${blocks === '' ? '' : ` (держит: ${blocks})`}`)
          }
        }

        const ready = readyTasks(data)
        if (ready.length > 0) {
          lines.push('', `Готово к работе: ${ready.length}`)
          for (const task of ready.slice(0, 10)) lines.push(`  ${describeTask(task)}`)
          if (ready.length > 10) lines.push(`  … и ещё ${ready.length - 10}`)

          // Куда пойдёт первая задача: без этого маршрутизация выглядит
          // случайной, а вопрос «почему на облако» задаётся каждый раз.
          const first = ready[0]
          const route = routeTask(
            { card: taskCard(first), estimatedTokens: first.estimated_tokens, splittable: first.splittable },
            cfg,
          )
          lines.push(
            '',
            `Маршрут первой задачи: ${ROLE_TITLES[route.role]} ` +
              `(${route.local ? 'локальная' : 'облачная'}) — ${route.reason}`,
          )
        } else if (summary.tasks > 0 && summary.counts.done < summary.tasks) {
          lines.push('', 'Готовых задач нет: все ждут зависимостей или решения по блокеру.')
        }

        if (args.flags.includes('--all')) {
          lines.push('', 'Все задачи:')
          for (const epic of data.epics) {
            const planRef = typeof epic.plan === 'string' && epic.plan !== '' ? ` → ${epic.plan}` : ''
            lines.push(`  ${label(epic.id, epic.title)} [${epic.status}]${planRef}`)
            for (const story of epic.stories) {
              lines.push(`    ${story.id} ${story.title} [${story.status}]`)
              for (const task of story.tasks) lines.push(`      ${describeTask(task)}`)
            }
          }
        }

        if (graph.errors > 0) {
          lines.push('', `Внимание: в графе ${graph.errors} ошибок — подробности: /sprint --graph`)
        }
        return result(lines.join('\n'))
      } catch (error) {
        return failure(`sprint не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/pending` — отложенные решения: список, добавление, закрытие. */
  commands.register({
    name: 'pending',
    description:
      'Отложенные решения: что ждёт ответа человека',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const path = resolve(cwd, cfg.sprint.pendingFile)

        const words = args.words
        const action = words[0] ?? 'list'

        if (action === 'list' || action === '') {
          const read = readPending(path)
          if (!read.ok) return failure(read.reason)
          const brief = pendingBrief(read, 50)
          if (brief === '') {
            return result('Отложенных решений нет. Работа не ждёт ответа.')
          }
          const closed = read.closed.length === 0 ? '' : `\n\nЗакрыто: ${read.closed.length}`
          return result(brief + closed)
        }

        if (action === 'add') {
          const question = stripQuotes(words.slice(1).join(' '))
          if (question === '') {
            return failure('Нужен текст вопроса: /pending add «вопрос»')
          }
          const added = addPending(path, { question })
          if (!added.ok) return failure(added.reason)
          return result(`Отложено: ${added.id} — ${question}\nРабота продолжается; ответ понадобится позже.`)
        }

        if (action === 'close') {
          const id = words[1] ?? ''
          const decision = stripQuotes(words.slice(2).join(' '))
          const closed = closePending(path, id, decision)
          if (!closed.ok) return failure(closed.reason)
          return result(`Закрыто: ${id}`)
        }

        return failure('Команды: /pending | /pending add «вопрос» | /pending close В-01 «решение»')
      } catch (error) {
        return failure(`pending не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/state` — собрать `STATE.md` из плана, спринта и отложенных решений. */
  commands.register({
    name: 'state',
    description:
      'Пересобрать STATE.md — одну страницу «где мы»',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)

        const planPath = resolve(cwd, cfg.memory.plan)
        const statePath = resolve(cwd, cfg.memory.state)
        const journalDir = resolve(cwd, cfg.memory.journal)

        const plan = readPlan(planPath)

        if (args.flags.includes('--show')) {
          if (!existsSync(statePath)) return failure(`Нет файла: ${cfg.memory.state}`)
          return result(readFileSync(statePath, 'utf8'))
        }

        if (args.flags.includes('--plan')) {
          if (plan.items.length === 0) {
            return result(`Крупных задач нет. Заполните ${cfg.memory.plan}.`)
          }
          const lines = [`Крупных задач: ${plan.items.length}`]
          for (const item of plan.items) lines.push(`  [${item.status}] ${label(item.id, item.title)}`)
          return result(lines.join('\n'))
        }

        const read = readRoadmap(resolve(cwd, cfg.sprint.file))
        if (!read.ok) return failure(read.reason)

        const pending = readPending(resolve(cwd, cfg.sprint.pendingFile))
        const links = checkPlanLinks(plan, read.data)

        // Ручной раздел «Что в работе» переживает пересборку: это
        // единственный текст, который пишет человек, и терять его при
        // каждом `/state` нельзя.
        let note = ''
        try {
          if (existsSync(statePath)) note = readStateNote(readFileSync(statePath, 'utf8'))
        } catch {
          /* старый STATE.md не прочитался — соберём без заметки */
        }

        const text = buildState({
          plan,
          sprint: read.data,
          pending,
          journals: listJournals(journalDir),
          note,
        })
        writeState(statePath, text)

        const lines = [`STATE.md собран: ${text.length} символов`]
        if (note !== '') lines.push('Раздел «Что в работе» сохранён из прежнего файла.')
        if (text.length > 4000) lines.push('Внимание: больше бюджета в 4000 символов.')
        if (links.findings.length > 0) {
          lines.push('')
          for (const item of links.findings) {
            lines.push(`[${item.level === 'error' ? 'ОШИБКА' : 'предупр'}] ${item.where}: ${item.message}`)
          }
        }
        return result(lines.join('\n'))
      } catch (error) {
        return failure(`state не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/journal` — летопись по направлениям. */
  commands.register({
    name: 'journal',
    description:
      'Журнал работы по направлениям',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const dir = resolve(cwd, cfg.memory.journal)

        const words = args.words
        const action = words[0] ?? 'list'

        if (action === 'list' || action === '') {
          const journals = listJournals(dir)
          if (journals.length === 0) return result('Журналов нет.')
          const lines = [`Направлений: ${journals.length}`]
          for (const item of journals) {
            const read = readJournal(dir, item.direction)
            const last = read.entries[0]
            lines.push(
              `  ${item.direction}: ${read.entries.length} записей, последняя: ` +
                (last === undefined ? 'пусто' : `${last.date} — ${last.title}`),
            )
          }
          return result(lines.join('\n'))
        }

        if (action === 'add') {
          const direction = stripQuotes(words[1] ?? '')
          const title = stripQuotes(words.slice(2).join(' '))
          if (direction === '') return failure('Нужно направление: /journal add «бой» «что сделано»')
          if (title === '') return failure('Нужно, что сделано: /journal add «бой» «что сделано»')
          const added = appendJournal(dir, direction, { title })
          if (!added.ok) return failure(added.reason)
          return result(`Записано в журнал «${direction}»: ${title}`)
        }

        if (action === 'show') {
          const direction = stripQuotes(words[1] ?? '')
          if (direction === '') return failure('Нужно направление: /journal show «бой»')
          const read = readJournal(dir, direction)
          if (!read.ok) return failure(read.reason)
          if (read.entries.length === 0) return result(`Журнал «${direction}» пуст.`)
          const lines = [`Журнал «${direction}»: ${read.entries.length} записей`]
          for (const entry of read.entries) {
            lines.push('', `${entry.date} — ${entry.title}`)
            if (entry.body !== '') lines.push(entry.body)
          }
          return result(lines.join('\n'))
        }

        return failure('Команды: /journal | /journal add «направление» «что сделано» | /journal show «направление»')
      } catch (error) {
        return failure(`journal не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/drift` — контроль расхождений: документ ↔ код ↔ статус. */
  commands.register({
    name: 'drift',
    description:
      'Проверить, не разошлись ли план, спринт и документы',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)

        const read = readRoadmap(resolve(cwd, cfg.sprint.file))
        if (!read.ok) return failure(read.reason)

        const docsRoot = resolve(cwd, cfg.docs.root)
        const journals = readAllJournals(resolve(cwd, cfg.memory.journal), parseJournal)

        const docFragments = []
        for (const file of listFragments(docsRoot)) {
          try {
            docFragments.push({ file, text: readFileSync(resolve(docsRoot, file), 'utf8') })
          } catch {
            /* о непрочитанном фрагменте скажет проверка индекса */
          }
        }

        const drift = checkDrift({
          plan: readPlan(resolve(cwd, cfg.memory.plan)),
          sprint: read.data,
          stateText: existsSync(resolve(cwd, cfg.memory.state))
            ? readFileSync(resolve(cwd, cfg.memory.state), 'utf8')
            : '',
          docsRoot,
          indexText: readIndexText(docsRoot) ?? '',
          listFragments: () => listFragments(docsRoot),
          projectRoot: cwd,
          docFragments,
          journalEntries: journals.entries,
          journalAvailable: journals.ok,
        })

        return result(driftReport(drift))
      } catch (error) {
        return failure(`drift не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/models` — роли, маршрутизация, локальный сервер. */
  commands.register({
    name: 'models',
    description:
      'Роли моделей и состояние локального сервера',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const action = args.words[0] ?? 'show'

        if (action === 'status') {
          const status = await serverStatus(cfg.models.localBaseUrl)
          const lines = []
          if (status.up) {
            lines.push(`Сервер отвечает: ${status.model || 'модель не названа'}`)
            if (status.context > 0) lines.push(`Окно контекста: ${status.context}`)
          } else {
            lines.push(`Сервер не отвечает: ${status.error}`)
            if (cfg.models.localBaseUrl === '') {
              lines.push('Адрес не задан: models.localBaseUrl в конфигурации.')
            }
          }
          return result(lines.join('\n'))
        }

        if (action === 'start') {
          const ensured = await ensureServer(cfg)
          const lines = [ensured.reason]
          if (ensured.output !== '') {
            lines.push('', 'Вывод скрипта:', ensured.output)
          }
          return ensured.ready ? result(lines.join('\n')) : failure(lines.join('\n'))
        }

        if (action === 'stop') {
          const stopped = await stopServer(cfg)
          const lines = [stopped.reason]
          if (stopped.output !== '') lines.push('', 'Вывод скрипта:', stopped.output)
          if (stopped.stillUp) {
            lines.push(
              '',
              'Сервер не остановился. Это ложный успех скрипта, а не отказ плагина:',
              'код возврата 0 при работающем сервере. Остановите вручную:',
              `  strata launch --stop --preset dsh-iq3xxs-64k`,
            )
          }
          return stopped.ok ? result(lines.join('\n')) : failure(lines.join('\n'))
        }

        const roles = resolveRoles(cfg.models)
        const lines = ['Роли:', describeRoles(cfg)]

        const directorReady = roles.director.ref !== null
        const executorReady = roles.executor.ref !== null
        if (!directorReady || !executorReady) {
          lines.push(
            '',
            'Не все роли настроены: models.director и models.executor в конфигурации.',
          )
        }

        if (cfg.models.localBaseUrl === '') {
          lines.push(
            '',
            'Локальный сервер не настроен (models.localBaseUrl): маршрутизация на локальную',
            'не работает, и задачи пойдут на облако. Это не ошибка, но и не экономия.',
          )
        } else {
          const status = await serverStatus(cfg.models.localBaseUrl)
          lines.push(
            '',
            status.up
              ? `Локальный сервер: отвечает, ${status.model || 'модель не названа'}`
              : `Локальный сервер: не отвечает (${status.error})`,
          )
        }

        lines.push(
          '',
          'Маршрут по умолчанию: локальная, если карточка полная.',
          'Нет карточки или не влезает — облако. Причина называется всегда.',
        )
        return result(lines.join('\n'))
      } catch (error) {
        return failure(`models не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/settings` — то же, что страница настроек, но текстом. */
  commands.register({
    name: 'settings',
    description:
      'Настройки плагина: обзор, возможности, правила, модели',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)

        const livePath = stateFile('live.json')
        const words = args.words
        const tab = (words[0] ?? 'overview').toLowerCase()

        // Переключение правила: `rules gitPush off`.
        if (tab === 'rules' && words.length >= 3) {
          const key = words[1]
          const value = words[2].toLowerCase()
          if (value !== 'on' && value !== 'off') {
            return failure(`нужно on или off, получено: ${value}`)
          }
          const live = readLive(livePath)
          // Не `result`: это имя занято вспомогательной функцией ответа.
          const changed = toggleGuard(live, key, value === 'on')
          if (!changed.ok) {
            return failure(`${changed.reason}\nДоступно: ${LIVE_GUARDS.join(', ')}`)
          }
          writeLive(livePath, changed.live)
          const title = GUARD_TITLES[key]?.title ?? key
          return result(
            `Правило «${title}» ${value === 'on' ? 'включено' : 'выключено'}. Действует сразу, без перезагрузки.`,
          )
        }

        if (tab === 'local') {
          const value = (words[1] ?? '').toLowerCase()
          if (value !== 'on' && value !== 'off') {
            return failure('нужно /settings local on или /settings local off')
          }
          const live = readLive(livePath)
          const changed = toggleLocalFirst(live, value === 'on')
          if (!changed.ok) return failure(changed.reason)
          writeLive(livePath, changed.live)
          return result(
            `Маршрут по умолчанию: ${value === 'on' ? 'локальная' : 'облачная'}. Действует сразу.`,
          )
        }

        if (tab === 'overview') {
          const data = overviewTab({ cwd, cfg })
          const lines = []
          if (data.problems.length > 0) {
            lines.push('План работ не прочитан:', ...data.problems.map((item) => `  ${item}`))
            return result(lines.join('\n'))
          }
          lines.push(`Этап: ${data.stage === '' ? 'не указан' : data.stage}`)
          if (data.sprint !== null) {
            lines.push(
              `Задачи: ${data.sprint.tasks}, готово ${data.sprint.done} (${data.sprint.percent}%), ` +
                `в работе ${data.sprint.doing}, к работе ${data.sprint.todo}`,
            )
            if (data.sprint.next !== null) {
              lines.push(`Следующая: ${data.sprint.next.id} ${data.sprint.next.title}`)
            }
          }
          if (data.pending.length > 0) {
            lines.push('', `Ждут решения: ${data.pending.length}`)
            for (const item of data.pending) lines.push(`  ${label(item.id, item.question)}`)
          }
          if (data.blockers.length > 0) {
            lines.push('', `Блокеры: ${data.blockers.length}`)
            for (const item of data.blockers) lines.push(`  ${label(item.id, item.title)}`)
          }
          if (data.drift !== null) {
            lines.push(
              '',
              data.drift.ok
                ? 'Расхождений нет.'
                : `Расхождений: ошибок ${data.drift.errors}, предупреждений ${data.drift.warnings}`,
            )
          }
          return result(lines.join('\n'))
        }

        if (tab === 'rules') {
          const live = readLive(livePath)
          const data = rulesTab({ cwd, cfg }, live, readDenialJournal(stateFile('guard-denials.json')))
          const lines = ['Правила (действуют сразу):']
          for (const row of data.guards) {
            lines.push(`  [${row.enabled ? 'x' : ' '}] ${row.key} — ${row.title}`)
            if (row.what !== '') lines.push(`        ${row.what}`)
          }
          if (data.denials.length > 0) {
            lines.push('', `Отказов в журнале: ${data.denials.length} (последние сверху)`)
            for (const entry of data.denials.slice(0, 5)) {
              lines.push(`  ${entry.at ?? ''} ${entry.tool ?? ''}: ${String(entry.reason ?? '').slice(0, 60)}`)
            }
          }
          lines.push('', 'Переключить: /settings rules <ключ> on|off')
          return result(lines.join('\n'))
        }

        if (tab === 'models') {
          const live = readLive(livePath)
          const data = modelsTab({ cwd, cfg }, live, undefined)
          const lines = ['Роли:']
          for (const row of data.roles) {
            const where = row.local ? 'локальная' : 'облачная'
            const same = row.sameAsExecutor ? ' (как исполнитель)' : ''
            lines.push(`  ${row.title}: ${row.model} — ${where}${same}`)
          }
          lines.push('', `Локальная первая: ${data.localFirst ? 'да' : 'нет'}`)
          return result(lines.join('\n'))
        }

        if (tab === 'capabilities') {
          const data = capabilitiesTab({ cwd, cfg }, { tools: {}, skills: {}, plugins: [] })
          const lines = [`Окно: ${data.windowDays} дней`]
          lines.push(`Инструментов: ${data.tools.length}, скиллов: ${data.skills.length}`)
          if (data.unused.length > 0) {
            lines.push('', `Не использовались: ${data.unused.join(', ')}`)
          }
          lines.push('', 'Частота копится при работе; подробности — на странице настроек.')
          return result(lines.join('\n'))
        }

        return failure(`Вкладки: ${TABS.map((key) => `${key} (${TAB_TITLES[key]})`).join(', ')}`)
      } catch (error) {
        return failure(`settings не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /**
   * `/deploy` — механическая часть выкладки.
   *
   * По ТЗ §8: поднять версию, собрать, выложить, проверить с сервера.
   * Первая версия делала два шага из четырёх и заканчивала фразой «сборку
   * выполняет модель» — то есть обещала шаг, которого не было.
   *
   * Порядок важен: локальный сервер модели останавливается **до** сборки
   * (`stopBeforeBuild`), иначе он жжёт память под сборкой, которую не
   * обслуживает. Остановка не отменяет выкладку: если сервер не поднялся,
   * останавливать нечего.
   *
   * Флаги: `--no-bump`, `--no-build`, `--no-sync`.
   */
  commands.register({
    name: 'deploy',
    description:
      'Выложить сборку на сервер',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const flag = (name) => args.flags.includes(name)
        const steps = []

        // ── 0. Локальный сервер перед сборкой ──────────────────────────────
        if (!shouldStopBeforeBuild(cfg, 'build')) {
          steps.push('Сервер: остановка перед сборкой выключена (models.stopBeforeBuild)')
        } else {
          try {
            const server = await serverStatus(cfg.models.localBaseUrl)
            if (server.up !== true) {
              steps.push('Сервер: не запущен — останавливать нечего')
            } else {
              const stopped = await stopServer(cfg)
              steps.push(
                stopped.ok
                  ? 'Сервер: остановлен перед сборкой'
                  : `Сервер: не остановлен — ${stopped.reason ?? 'причина не названа'}`,
              )
            }
          } catch (error) {
            steps.push(`Сервер: состояние не проверено (${error instanceof Error ? error.message : String(error)})`)
          }
        }

        // ── 1. Версия ──────────────────────────────────────────────────────
        const bumpScript = join(cwd, 'tools', 'bump-version.mjs')
        if (flag('--no-bump')) {
          steps.push('Подъём версии: пропущен (--no-bump)')
        } else if (existsSync(bumpScript)) {
          const run = await runCommand(ctx, ['node', bumpScript], cwd, 120000)
          steps.push(
            run.ok
              ? `Подъём версии: готово\n${tail(run.stdout)}`
              : `Подъём версии: ОШИБКА (код ${run.exitCode})\n${tail(run.stderr || run.stdout)}`,
          )
        } else {
          steps.push('Подъём версии: скрипта tools/bump-version.mjs нет — шаг пропущен')
        }

        // ── 2. Сборка ──────────────────────────────────────────────────────
        if (flag('--no-build')) {
          steps.push('Сборка: пропущена (--no-build)')
        } else {
          // Сборка проекта — его собственный скрипт: у каждой игры свой набор
          // платформ и свои пресеты экспорта. Придумывать за неё нельзя.
          const buildScript = ['tools/build-platforms.ps1', 'tools/build-alpha.ps1', 'tools/build.ps1']
            .map((rel) => join(cwd, rel))
            .find((path) => existsSync(path))

          if (buildScript !== undefined) {
            const run = await runCommand(
              ctx,
              powershellScript(buildScript),
              cwd,
              1800000,
            )
            steps.push(
              run.ok
                ? `Сборка: готово (${relative(cwd, buildScript).replace(/\\/g, '/')})\n${tail(run.stdout)}`
                : `Сборка: ОШИБКА (код ${run.exitCode})\n${tail(run.stderr || run.stdout)}`,
            )
          } else {
            const presets = join(cwd, 'export_presets.cfg')
            const srcPresets = join(cwd, 'src', 'export_presets.cfg')
            if (existsSync(presets) || existsSync(srcPresets)) {
              steps.push(
                'Сборка: есть export_presets.cfg, но нет скрипта сборки. ' +
                  'Соберите через godot_export — команда не угадывает пресеты и пути вывода.',
              )
            } else {
              steps.push('Сборка: ни скрипта сборки, ни export_presets.cfg — шаг пропущен')
            }
          }
        }

        // ── 3. Выкладка и проверка ─────────────────────────────────────────
        // sync-server.ps1 сам проверяет результат с сервера и возвращает 0/1.
        // Поэтому «проверка» — это его код возврата, а не отдельная выдумка.
        if (flag('--no-sync')) {
          steps.push('Выкладка: пропущена (--no-sync)')
        } else {
          const syncScript = join(cwd, 'infra', 'sync-server.ps1')
          if (!existsSync(syncScript)) {
            steps.push('Выкладка: скрипта infra/sync-server.ps1 нет — шаг пропущен')
          } else {
            const run = await runCommand(
              ctx,
              powershellScript(syncScript),
              cwd,
              1800000,
            )
            steps.push(
              run.ok
                ? `Выкладка: готово, проверка с сервера пройдена\n${tail(run.stdout)}`
                : `Выкладка: ОШИБКА (код ${run.exitCode}) — проверка с сервера не прошла\n${tail(run.stderr || run.stdout)}`,
            )
          }
        }

        return result(steps.join('\n'))
      } catch (error) {
        return failure(`deploy не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /**
   * `/session-close` — закрыть сессию так, чтобы следующая была дешевле.
   *
   * По ТЗ §8 команда делает: журнал, чекпоинт, `STATE.md`, коммит, выкладку.
   * Первая версия делала полтора шага из пяти: писала строку в журнал и
   * сообщала число изменённых файлов. Сессия закрывалась «успешно», а
   * `STATE.md` оставался старым, расхождения не проверялись, сервер
   * продолжал жечь память. Здесь — все шаги, каждый с честным результатом.
   *
   * Флаги: `--no-commit`, `--no-deploy`, `--no-check`.
   */
  commands.register({
    name: 'session-close',
    description:
      'Закрыть сессию: журнал, состояние, выкладка, коммит',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const flag = (name) => args.flags.includes(name)
        const steps = []
        const now = new Date().toISOString().slice(0, 10)

        // ── 1. Журнал ──────────────────────────────────────────────────────
        const journalDir = resolve(cwd, cfg.memory.journal)
        try {
          const written = appendJournal(journalDir, 'session', {
            title: 'сессия закрыта',
            date: now,
            body: `Закрыто командой /session-close. Чекпоинт: \`${cfg.memory.checkpoint}\`.`,
          })
          steps.push(
            written.ok
              ? `Журнал: дописано в ${cfg.memory.journal}/session.md`
              : `Журнал: не записан — ${written.reason}`,
          )
        } catch (error) {
          steps.push(`Журнал: не записан (${error instanceof Error ? error.message : String(error)})`)
        }

        // ── 2. Чекпоинт ────────────────────────────────────────────────────
        // Файл, из которого следующий запуск продолжает после обрыва.
        const checkpointPath = resolve(cwd, cfg.memory.checkpoint)
        try {
          mkdirSync(dirname(checkpointPath), { recursive: true })
          const sprintRead = readRoadmap(resolve(cwd, cfg.sprint.file))
          const lines = [`# Чекпоинт сессии ${now}`, '']
          if (sprintRead.ok) {
            const summary = sprintSummary(sprintRead.data)
            lines.push(`Спринт: ${summary.total} задач, закрыто ${summary.done}`)
            const ready = readyTasks(sprintRead.data)
            if (ready.length > 0) {
              lines.push('', '## Готово к работе', '')
              for (const item of ready.slice(0, 8)) {
                lines.push(`- ${label(typeof item.id === 'string' ? item.id : '', item.title ?? '')}`)
              }
            }
          } else {
            lines.push(`План работ: ${sprintRead.reason}`)
          }
          const status = await runCommand(ctx, ['git', 'status', '--porcelain'], cwd, 60000)
          if (status.ok) {
            const changed = status.stdout.trim() === '' ? 0 : status.stdout.trim().split('\n').length
            lines.push('', '## Незакоммиченное', '', changed === 0 ? '_чисто_' : `Изменённых файлов: ${changed}`)
          }
          writeFileSync(checkpointPath, `${lines.join('\n')}\n`, 'utf8')
          steps.push(`Чекпоинт: ${cfg.memory.checkpoint}`)
        } catch (error) {
          steps.push(`Чекпоинт: не записан (${error instanceof Error ? error.message : String(error)})`)
        }

        // ── 3. STATE.md ────────────────────────────────────────────────────
        const statePath = resolve(cwd, cfg.memory.state)
        try {
          const sprintRead = readRoadmap(resolve(cwd, cfg.sprint.file))
          if (!sprintRead.ok) {
            steps.push(`Состояние: не пересобрано — ${sprintRead.reason}`)
          } else {
            let note = ''
            if (existsSync(statePath)) note = readStateNote(readFileSync(statePath, 'utf8'))
            const text = buildState({
              plan: readPlan(resolve(cwd, cfg.memory.plan)),
              sprint: sprintRead.data,
              pending: readPending(resolve(cwd, cfg.sprint.pendingFile)),
              journals: listJournals(journalDir),
              note,
            })
            writeState(statePath, text)
            steps.push(`Состояние: ${cfg.memory.state} пересобран (${text.length} символов)`)
          }
        } catch (error) {
          steps.push(`Состояние: не пересобрано (${error instanceof Error ? error.message : String(error)})`)
        }

        // ── 4. Расхождения ─────────────────────────────────────────────────
        if (flag('--no-check')) {
          steps.push('Расхождения: проверка пропущена (--no-check)')
        } else {
          try {
            const sprintRead = readRoadmap(resolve(cwd, cfg.sprint.file))
            const docsRoot = resolve(cwd, cfg.docs.root)
            if (!sprintRead.ok) {
              steps.push(`Расхождения: не проверены — ${sprintRead.reason}`)
            } else {
              const docFragments = []
              for (const file of listFragments(docsRoot)) {
                try {
                  docFragments.push({ file, text: readFileSync(resolve(docsRoot, file), 'utf8') })
                } catch {
                  /* о непрочитанном фрагменте скажет проверка индекса */
                }
              }
              const journalRead = readAllJournals(resolve(cwd, cfg.memory.journal), parseJournal)
              const findings = checkDrift({
                plan: readPlan(resolve(cwd, cfg.memory.plan)),
                sprint: sprintRead.data,
                stateText: existsSync(statePath) ? readFileSync(statePath, 'utf8') : '',
                docsRoot,
                indexText: readIndexText(docsRoot) ?? '',
                listFragments: () => listFragments(docsRoot),
                projectRoot: cwd,
                docFragments,
                journalEntries: journalRead.entries,
                journalAvailable: journalRead.ok,
              })
              const errors = findings.filter((item) => item.level === 'error')
              steps.push(
                errors.length === 0
                  ? `Расхождения: ${findings.length === 0 ? 'нет' : `${findings.length} предупреждений, ошибок нет`}`
                  : `Расхождения: ОШИБОК ${errors.length} — ${errors[0].where}: ${errors[0].message}`,
              )
            }
          } catch (error) {
            steps.push(`Расхождения: не проверены (${error instanceof Error ? error.message : String(error)})`)
          }
        }

        // ── 5. Документация ────────────────────────────────────────────────
        if (cfg.docs.buildOnSessionClose === true) {
          try {
            const docsRoot = resolve(cwd, cfg.docs.root)
            const check = checkDocs(docsRoot)
            const errors = check.findings.filter((item) => item.level === 'error')
            if (errors.length > 0) {
              steps.push(`Документация: не собрана, ошибок ${errors.length}`)
            } else {
              const built = buildGdd(docsRoot)
              if (built.ok) {
                writeFileSync(resolve(cwd, cfg.docs.build), built.text, 'utf8')
                steps.push(`Документация: ${cfg.docs.build} собран (${built.count} фрагментов)`)
              } else {
                steps.push(`Документация: не собрана — ${built.reason}`)
              }
            }
          } catch (error) {
            steps.push(`Документация: не собрана (${error instanceof Error ? error.message : String(error)})`)
          }
        }

        // ── 6. Локальный сервер ────────────────────────────────────────────
        try {
          const server = await serverStatus(cfg.models.localBaseUrl)
          if (server.up !== true) {
            steps.push('Сервер: не запущен')
          } else {
            const stopped = await stopServer(cfg)
            steps.push(stopped.ok ? 'Сервер: остановлен' : `Сервер: не остановлен — ${stopped.reason ?? ''}`)
          }
        } catch (error) {
          steps.push(`Сервер: состояние не проверено (${error instanceof Error ? error.message : String(error)})`)
        }

        // ── 7. Выкладка ────────────────────────────────────────────────────
        if (flag('--no-deploy')) {
          steps.push('Выкладка: пропущена (--no-deploy)')
        } else {
          const syncScript = join(cwd, 'infra', 'sync-server.ps1')
          if (!existsSync(syncScript)) {
            steps.push('Выкладка: скрипта infra/sync-server.ps1 нет — шаг пропущен')
          } else {
            const run = await runCommand(
              ctx,
              powershellScript(syncScript),
              cwd,
            )
            steps.push(
              run.ok
                ? `Выкладка: готово\n${tail(run.stdout)}`
                : `Выкладка: ОШИБКА (код ${run.exitCode})\n${tail(run.stderr || run.stdout)}`,
            )
          }
        }

        // ── 8. Коммит ──────────────────────────────────────────────────────
        if (flag('--no-commit') || cfg.commit !== 'onSessionClose') {
          steps.push(`Коммит: пропущен (${flag('--no-commit') ? '--no-commit' : `commit: ${cfg.commit}`})`)
        } else {
          const status = await runCommand(ctx, ['git', 'status', '--porcelain'], cwd, 60000)
          if (!status.ok) {
            steps.push(`Коммит: git недоступен (${tail(status.stderr || status.reason || '')})`)
          } else if (status.stdout.trim() === '') {
            steps.push('Коммит: изменений нет')
          } else {
            const changed = status.stdout.trim().split('\n').length
            steps.push(`Коммит: изменений ${changed} — сообщение пишет модель, git add/commit за ней`)
          }
        }

        return result(steps.join('\n'))
      } catch (error) {
        return failure(
          `session-close не выполнен: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    },
  })

  // Список собирается по факту регистрации, а не пишется руками: жёсткая
  // строка уже соврала — в логе не было /sprint, хотя команда работала.
  // Лог, который расходится с действительностью, хуже отсутствия лога.
  log.info(`команды зарегистрированы: ${names.join(', ')}`)
}

// Сборка и проверка документации живут в docs.mjs; здесь только реэкспорт,
// чтобы старые вызовы продолжали работать и не было второго источника истины.
export { buildGdd, checkDocs, listFragments, parseFrontmatter, readIndex } from './docs.mjs'
