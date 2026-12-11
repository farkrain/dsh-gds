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

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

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
  ['docs/SPEC.md', 'docs/SPEC.md'],
  ['docs/PLAN.md', 'docs/PLAN.md'],
  ['docs/DECISIONS-PENDING.md', 'docs/DECISIONS-PENDING.md'],
  ['design/gdd/INDEX.md', 'design/gdd/INDEX.md'],
  ['design/gdd/concept', null],
  ['design/gdd/lore', null],
  ['design/gdd/systems', null],
  ['design/gdd/balance', null],
  ['.agents/journal', null],
  ['.agents/tasks', null],
  ['STATE.md', 'STATE.md'],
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
export function resolveCwd(invocation) {
  const agent = invocation && invocation.agent ? invocation.agent : null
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
  const out = { from: '', positional: '', flags: [] }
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
    if (out.positional === '') out.positional = token
  }
  return out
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
 * Копирует проект из другого каталога слиянием: существующие файлы не
 * перезаписываются. Символические ссылки не разыменовываются.
 */
export function importProject(fromDir, toDir, options = {}) {
  const skip = new Set(['.git', 'node_modules', '.archive', 'var', '.verify-logs'])
  const limit = options.limit ?? 20000
  const copied = []
  const kept = []
  let seen = 0

  const walk = (relative) => {
    if (seen > limit) return
    const source = join(fromDir, relative)
    let entries
    try {
      entries = readdirSync(source, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (seen > limit) return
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
  return { copied, kept, truncated: seen > limit }
}

/**
 * Собирает GDD из фрагментов.
 *
 * Порядок берётся из INDEX.md: строки таблиц вида `| ID | Название | Файл | ... |`.
 * Frontmatter и служебные пометки вырезаются, перелинковка не добавляется —
 * результат читается как один непрерывный документ.
 */
export function buildGdd(docsRoot) {
  const indexPath = join(docsRoot, 'INDEX.md')
  if (!existsSync(indexPath)) {
    return { ok: false, reason: `нет индекса: ${indexPath}` }
  }

  const index = readFileSync(indexPath, 'utf8')
  const files = []
  for (const line of index.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map((cell) => cell.trim())
    // Ищем ячейку, похожую на путь к markdown-фрагменту.
    for (const cell of cells) {
      const match = cell.match(/`?([\w./-]+\.md)`?/)
      if (!match) continue
      const candidate = match[1]
      if (candidate === 'INDEX.md' || candidate === 'GDD.md') continue
      if (!files.includes(candidate)) files.push(candidate)
      break
    }
  }

  const parts = []
  const missing = []
  for (const relative of files) {
    const full = join(docsRoot, relative)
    if (!existsSync(full)) {
      missing.push(relative)
      continue
    }
    const raw = readFileSync(full, 'utf8')
    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
    parts.push(body)
  }

  if (parts.length === 0) {
    return { ok: false, reason: 'в индексе нет существующих фрагментов', missing }
  }

  const text = `${parts.join('\n\n---\n\n')}\n`
  return { ok: true, text, count: parts.length, missing }
}

/** Запускает команду через сервис subprocess. Возвращает код и вывод. */
async function runCommand(ctx, argv, cwd, timeoutMs = 600000) {
  const subprocess = ctx && ctx.subprocess ? ctx.subprocess : null
  if (!subprocess) return { ok: false, reason: 'сервис subprocess недоступен' }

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
 * Регистрирует команды.
 *
 * ПОЧЕМУ НИ У ОДНОЙ КОМАНДЫ НЕТ `input`.
 * Клиент при объявленном `input` не выполняет команду сразу: он захватывает
 * строку как начало ввода и ждёт аргументы (`if (desc.input !== void 0)
 * return { claim: this.leadingClaim(...) }` в dsh-client-ui-commands). На
 * практике это выглядело так: выбираешь `/init` в меню, нажимаешь Enter с
 * пустым вводом — ничего не происходит.
 *
 * Аргументы при этом не теряются: всё после имени команды приходит в
 * `rawInput` (README dsh-commands: «Everything after the name — including
 * separator whitespace — is the command's rawInput»). Поэтому `/init --from
 * E:\путь` работает без объявленной подсказки, а команда без аргументов
 * запускается с первого Enter. Подсказки по флагам живут в описании.
 *
 * @param scoped контекст с сервисом commands
 * @param ctx контекст плагина (для subprocess и лога)
 * @param cfg нормализованная конфигурация
 * @param log логгер
 * @param root каталог плагина (для шаблонов)
 */
export function registerCommands(scoped, ctx, cfg, log, root) {
  const templatesDir = join(root, 'templates')

  /** `/init` — три ветки из ТЗ §13. */
  scoped.commands.register({
    name: 'init',
    description:
      'Развернуть структуру проекта: скелет в пустой папке, достройка существующего или импорт чужого (--from <путь>)',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const target = resolve(cwd)

        // Ветка импорта: копируем чужой проект слиянием.
        if (args.from !== '') {
          const fromDir = resolve(args.from)
          if (!existsSync(fromDir) || !statSync(fromDir).isDirectory()) {
            return failure(`Каталог-источник не найден: ${fromDir}`)
          }
          const resultImport = importProject(fromDir, target)
          const lines = [
            `Импорт из ${fromDir} в ${target}`,
            `Скопировано файлов: ${resultImport.copied.length}`,
            `Оставлено без изменений (уже были): ${resultImport.kept.length}`,
          ]
          if (resultImport.truncated) lines.push('Внимание: достигнут предел файлов, импорт неполный')
          if (resultImport.copied.length > 0) {
            lines.push('', 'Скопировано:', ...resultImport.copied.slice(0, 20).map((f) => `  ${f}`))
            if (resultImport.copied.length > 20) lines.push(`  … и ещё ${resultImport.copied.length - 20}`)
          }
          return result(lines.join('\n'))
        }

        const markers = detectProject(target)
        const kind = detectKind(target)

        // Ветка «пусто» и «есть проект» — обе достраивают недостающее.
        const { created, skipped } = buildSkeleton(target, templatesDir)
        const lines = [
          markers.length === 0
            ? `Пустая папка: создаю скелет в ${target}`
            : `Найден проект${kind === null ? '' : ` (${kind})`}: ${markers.join(', ')}`,
          '',
          `Создано: ${created.length}`,
          ...created.map((f) => `  + ${f}`),
        ]
        if (skipped.length > 0) {
          lines.push(`Уже было, не тронуто: ${skipped.length}`)
          lines.push(...skipped.map((f) => `  = ${f}`))
        }
        lines.push('', 'Дальше: заполните docs/SPEC.md и design/gdd/INDEX.md.')
        return result(lines.join('\n'))
      } catch (error) {
        return failure(`init не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/gdd` — сборка полного документа из фрагментов. */
  scoped.commands.register({
    name: 'gdd',
    description: 'Собрать GDD из фрагментов в один документ; --check — только проверить, без записи',
    handler: (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const docsRoot = resolve(cwd, cfg.docs.root)
        const built = buildGdd(docsRoot)

        if (!built.ok) {
          return failure(
            `Сборка не выполнена: ${built.reason}\n` +
              `Ожидается ${cfg.docs.index} с таблицами, где указаны файлы фрагментов.`,
          )
        }

        const lines = [`Собрано фрагментов: ${built.count}`]
        if (built.missing.length > 0) {
          lines.push(`Отсутствуют (указаны в индексе, но нет файлов): ${built.missing.length}`)
          lines.push(...built.missing.map((f) => `  ? ${f}`))
        }

        if (args.flags.includes('--check')) {
          lines.push('', 'Режим проверки: файл не записан.')
          return result(lines.join('\n'))
        }

        const outPath = resolve(cwd, cfg.docs.build)
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, built.text, 'utf8')
        lines.push('', `Записано: ${outPath} (${built.text.length} символов)`)
        if (cfg.docs.pdf) {
          lines.push('PDF: сборка требует отдельного шага (задача 8).')
        }
        return result(lines.join('\n'))
      } catch (error) {
        return failure(`gdd не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/deploy` — механическая часть выкладки. */
  scoped.commands.register({
    name: 'deploy',
    description:
      'Выложить сборку: поднять версию, собрать, отправить на сервер; --no-bump — без подъёма версии',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const steps = []

        const bumpScript = join(cwd, 'tools', 'bump-version.mjs')
        if (args.flags.includes('--no-bump')) {
          steps.push('Подъём версии: пропущен (--no-bump)')
        } else if (existsSync(bumpScript)) {
          const run = await runCommand(ctx, ['node', bumpScript], cwd, 120000)
          steps.push(
            run.ok
              ? `Подъём версии: готово\n${tail(run.stdout)}`
              : `Подъём версии: ОШИБКА (код ${run.exitCode})\n${tail(run.stderr || run.stdout)}`,
          )
        } else {
          steps.push('Подъём версии: скрипт tools/bump-version.mjs не найден — шаг пропущен')
        }

        const syncScript = join(cwd, 'infra', 'sync-server.ps1')
        if (existsSync(syncScript)) {
          const run = await runCommand(
            ctx,
            ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', syncScript],
            cwd,
          )
          steps.push(
            run.ok
              ? `Отправка на сервер: готово\n${tail(run.stdout)}`
              : `Отправка на сервер: ОШИБКА (код ${run.exitCode})\n${tail(run.stderr || run.stdout)}`,
          )
        } else {
          steps.push('Отправка на сервер: скрипт infra/sync-server.ps1 не найден — шаг пропущен')
        }

        steps.push('', 'Сборку клиента выполняет модель через godot_export (задача 9).')
        return result(steps.join('\n'))
      } catch (error) {
        return failure(`deploy не выполнен: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  /** `/session-close` — журнал, чекпоинт, коммит. */
  scoped.commands.register({
    name: 'session-close',
    description:
      'Закрыть сессию: записать журнал, обновить состояние, показать изменения git; --no-commit — без коммита',
    handler: async (invocation) => {
      try {
        const args = parseArgs(invocation.rawInput)
        const cwd = resolveCwd(invocation)
        if (cwd === null) return failure(NO_CWD)
        const steps = []
        const now = new Date().toISOString().slice(0, 10)

        // Чекпоинт: дописываем строку в журнал по направлениям.
        const journalDir = resolve(cwd, cfg.memory.journal)
        const journalFile = join(journalDir, 'session.md')
        try {
          mkdirSync(journalDir, { recursive: true })
          const header = existsSync(journalFile) ? '' : '# Журнал сессий\n\n'
          const line = `- ${now}: сессия закрыта через /session-close\n`
          writeFileSync(journalFile, header + (existsSync(journalFile) ? readFileSync(journalFile, 'utf8') : '') + line, 'utf8')
          steps.push(`Журнал: записано в ${journalFile}`)
        } catch (error) {
          steps.push(`Журнал: не записан (${error instanceof Error ? error.message : String(error)})`)
        }

        // Состояние: проверяем наличие, но не переписываем — это работа модели.
        const statePath = resolve(cwd, cfg.memory.state)
        steps.push(
          existsSync(statePath)
            ? `Состояние: ${statePath} на месте (обновляет модель по смыслу)`
            : `Состояние: ${statePath} отсутствует — создайте через /init`,
        )

        // Коммит.
        if (args.flags.includes('--no-commit')) {
          steps.push('Коммит: пропущен (--no-commit)')
        } else {
          const status = await runCommand(ctx, ['git', 'status', '--porcelain'], cwd, 60000)
          if (!status.ok) {
            steps.push(`Коммит: git недоступен (${tail(status.stderr || status.reason || '')})`)
          } else if (status.stdout.trim() === '') {
            steps.push('Коммит: изменений нет')
          } else {
            const changed = status.stdout.trim().split('\n').length
            steps.push(`Коммит: изменений ${changed} — выполните git add/commit с осмысленным сообщением`)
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

  log.info('команды зарегистрированы: init, gdd, deploy, session-close')
}
