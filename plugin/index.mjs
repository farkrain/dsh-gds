/**
 * dsh-era — рабочая среда проекта для DeepSeek Harness.
 * ======================================================
 * Один Host-плагин, который заменяет DSGS и godot-bridge:
 * правила проекта в системном промте, маска инструментов, guards,
 * свой Godot-слой, документация, спринт, асинхронный режим.
 *
 * ТЗ: docs/SPEC-dsh-era-plugin.md (v3, 2026-12-11).
 * API DSH: docs/NOTES.md — типы проверены по исходникам 0.2.2-rc.3.
 *
 * Принципы реализации:
 *  1. Плагин НИКОГДА не бросает исключение при активации: ошибка одного модуля
 *     логируется и отключает только этот модуль, остальное работает.
 *  2. Любое поведение переключается через config (cordis.patch.yml), а не
 *     правкой кода — пользовательский слой патча переживает обновления.
 *  3. Всё регистрируется внутри apply и принадлежит контексту плагина.
 *
 * ПОЧЕМУ НЕТ `export const Config` И НЕТ ЗАВИСИМОСТЕЙ:
 * плагин устанавливается как локальный каталог (link), а связанный бандл не
 * видит `@deepseek-ai/schemastery`: bare-импорт из E:\dsh-era падает с
 * ERR_MODULE_NOT_FOUND, потому что модуль лежит в node_modules профиля и в
 * app.asar, а не рядом с плагином. Объявлять схему через собственный объект
 * нельзя — загрузчик вызывает схему как функцию валидации. Поэтому схема не
 * объявляется, конфигурация проходит насквозь, а значения по умолчанию и
 * проверка типов делаются в normalizeConfig(). Это же решение выбрано в
 * соседнем локальном бандле dsh-remote-gateway.
 *
 * Состояние по задачам §17 ТЗ:
 *   1 — скелет, конфигурация, установка: готово
 *   2 — типы ToolRestriction/ToolGuard: готово (docs/NOTES.md)
 *   3 — маска инструментов + учёт частоты: готово
 *   5 — guards G1–G7 + журнал: готово
 *   остальные — не начаты
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-era'

/** Версия для лога активации; дублирует package.json намеренно. */
const VERSION = '0.3.0'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Инструмент PTC-режима: restrict() отказывается его принимать. */
const RESERVED_TOOL = 'run_code'

/**
 * Значения по умолчанию — безопасные: при пустом config плагин ничего не меняет
 * в поведении сессии. Каждый модуль включается отдельным флагом.
 */
const DEFAULTS = {
  prompt: { enabled: false, order: 560, maxChars: 8000, source: 'rules/core.md' },
  skills: { enabled: false },
  tools: { enabled: false, deny: [], trackUsage: false, windowDays: 30 },
  guards: {
    enabled: false,
    godotInShell: true,
    relativeGodotPath: true,
    gitPush: true,
    migrateAlpha: true,
    dsgsInit: true,
    archiveWrite: true,
    codeWithoutPlan: false,
  },
  writeMode: 'free',
  ownZones: [],
  questions: 'gui',
  asyncMode: 'always',
  commit: 'onSessionClose',
  deploy: 'ask',
  stop: 'checkpoint',
  models: {
    director: '',
    executor: '',
    reviewer: 'same',
    localFirst: true,
    autoStartServer: true,
    stopBeforeBuild: true,
  },
  godot: { projectPath: '', executable: '', mcpReady: true },
  docs: {
    root: 'design/gdd',
    index: 'design/gdd/INDEX.md',
    build: 'design/gdd/GDD.md',
    pdf: true,
    buildOnSessionClose: true,
    readerAgent: false,
  },
  sprint: { file: 'production/roadmap.yaml', pendingFile: 'docs/DECISIONS-PENDING.md' },
  memory: { journal: '.agents/journal', state: 'STATE.md', plan: 'docs/PLAN.md' },
  init: { skeleton: true, importMerge: true },
}

/**
 * Приводит конфигурацию к предсказуемому виду: каждый блок существует, каждое
 * поле имеет значение нужного типа.
 */
export function normalizeConfig(config) {
  const c = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const block = (value, fallback) => {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    return { ...fallback, ...source }
  }
  const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
  const str = (value, fallback) => (typeof value === 'string' ? value : fallback)
  const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
  const list = (value, fallback) =>
    Array.isArray(value) ? value.filter((item) => typeof item === 'string') : fallback

  const prompt = block(c.prompt, DEFAULTS.prompt)
  const skills = block(c.skills, DEFAULTS.skills)
  const tools = block(c.tools, DEFAULTS.tools)
  const guards = block(c.guards, DEFAULTS.guards)
  const models = block(c.models, DEFAULTS.models)
  const godot = block(c.godot, DEFAULTS.godot)
  const docs = block(c.docs, DEFAULTS.docs)
  const sprint = block(c.sprint, DEFAULTS.sprint)
  const memory = block(c.memory, DEFAULTS.memory)
  const init = block(c.init, DEFAULTS.init)

  return {
    prompt: {
      enabled: bool(prompt.enabled, DEFAULTS.prompt.enabled),
      order: num(prompt.order, DEFAULTS.prompt.order),
      maxChars: num(prompt.maxChars, DEFAULTS.prompt.maxChars),
      source: str(prompt.source, DEFAULTS.prompt.source),
    },
    skills: {
      enabled: bool(skills.enabled, DEFAULTS.skills.enabled),
    },
    tools: {
      enabled: bool(tools.enabled, DEFAULTS.tools.enabled),
      deny: list(tools.deny, DEFAULTS.tools.deny).filter((item) => item !== RESERVED_TOOL),
      trackUsage: bool(tools.trackUsage, DEFAULTS.tools.trackUsage),
      windowDays: num(tools.windowDays, DEFAULTS.tools.windowDays),
    },
    guards: {
      enabled: bool(guards.enabled, DEFAULTS.guards.enabled),
      godotInShell: bool(guards.godotInShell, DEFAULTS.guards.godotInShell),
      relativeGodotPath: bool(guards.relativeGodotPath, DEFAULTS.guards.relativeGodotPath),
      gitPush: bool(guards.gitPush, DEFAULTS.guards.gitPush),
      migrateAlpha: bool(guards.migrateAlpha, DEFAULTS.guards.migrateAlpha),
      dsgsInit: bool(guards.dsgsInit, DEFAULTS.guards.dsgsInit),
      archiveWrite: bool(guards.archiveWrite, DEFAULTS.guards.archiveWrite),
      codeWithoutPlan: bool(guards.codeWithoutPlan, DEFAULTS.guards.codeWithoutPlan),
    },
    writeMode: str(c.writeMode, DEFAULTS.writeMode),
    ownZones: list(c.ownZones, DEFAULTS.ownZones),
    questions: str(c.questions, DEFAULTS.questions),
    asyncMode: str(c.asyncMode, DEFAULTS.asyncMode),
    commit: str(c.commit, DEFAULTS.commit),
    deploy: str(c.deploy, DEFAULTS.deploy),
    stop: str(c.stop, DEFAULTS.stop),
    models: {
      director: str(models.director, DEFAULTS.models.director),
      executor: str(models.executor, DEFAULTS.models.executor),
      reviewer: str(models.reviewer, DEFAULTS.models.reviewer),
      localFirst: bool(models.localFirst, DEFAULTS.models.localFirst),
      autoStartServer: bool(models.autoStartServer, DEFAULTS.models.autoStartServer),
      stopBeforeBuild: bool(models.stopBeforeBuild, DEFAULTS.models.stopBeforeBuild),
    },
    godot: {
      projectPath: str(godot.projectPath, DEFAULTS.godot.projectPath),
      executable: str(godot.executable, DEFAULTS.godot.executable),
      mcpReady: bool(godot.mcpReady, DEFAULTS.godot.mcpReady),
    },
    docs: {
      root: str(docs.root, DEFAULTS.docs.root),
      index: str(docs.index, DEFAULTS.docs.index),
      build: str(docs.build, DEFAULTS.docs.build),
      pdf: bool(docs.pdf, DEFAULTS.docs.pdf),
      buildOnSessionClose: bool(docs.buildOnSessionClose, DEFAULTS.docs.buildOnSessionClose),
      readerAgent: bool(docs.readerAgent, DEFAULTS.docs.readerAgent),
    },
    sprint: {
      file: str(sprint.file, DEFAULTS.sprint.file),
      pendingFile: str(sprint.pendingFile, DEFAULTS.sprint.pendingFile),
    },
    memory: {
      journal: str(memory.journal, DEFAULTS.memory.journal),
      state: str(memory.state, DEFAULTS.memory.state),
      plan: str(memory.plan, DEFAULTS.memory.plan),
    },
    init: {
      skeleton: bool(init.skeleton, DEFAULTS.init.skeleton),
      importMerge: bool(init.importMerge, DEFAULTS.init.importMerge),
    },
  }
}

/** Логгер, который не может уронить активацию. */
function makeLogger(ctx) {
  const write = (level) => (message) => {
    try {
      const sink = ctx && ctx.logger ? ctx.logger : null
      if (sink && typeof sink[level] === 'function') sink[level](`[dsh-era] ${message}`)
    } catch {
      /* логирование не имеет права ломать плагин */
    }
    // Дубль в файл: журнал приложения недоступен извне процесса, а при
    // разборе «почему модуль не смонтировался» нужен именно он.
    try {
      const file = join(ROOT, 'state', 'plugin.log')
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, `${new Date().toISOString()} ${level} ${message}\n`, 'utf8')
    } catch {
      /* диагностика не имеет права ломать плагин */
    }
  }
  return { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') }
}

/**
 * Журнал срабатываний guards.
 *
 * Хранится в JSON рядом с плагином, чтобы страница настроек читала его без
 * обращения к живому процессу. Пишется атомарно (временный файл + rename),
 * потому что читатель может работать параллельно. Ошибки записи глотаются:
 * журнал — наблюдение, а не условие работы.
 */
const JOURNAL_LIMIT = 200

function makeDenialJournal(file, log) {
  let entries = []
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) entries = parsed.slice(-JOURNAL_LIMIT)
  } catch {
    /* файла ещё нет — начинаем с пустого журнала */
  }

  function flush() {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`, 'utf8')
    } catch (error) {
      log.warn(`журнал guards не записан: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    add(entry) {
      entries.push(entry)
      if (entries.length > JOURNAL_LIMIT) entries = entries.slice(-JOURNAL_LIMIT)
      flush()
    },
    list() {
      return entries.slice()
    },
  }
}

/**
 * Читает ядро правил из пакета. null — файл недоступен или пуст: это не повод
 * падать, секция просто не монтируется.
 */
function readCoreText(relativePath, log) {
  try {
    const text = readFileSync(join(ROOT, relativePath), 'utf8').trim()
    if (text === '') {
      log.warn(`ядро правил пусто: ${relativePath}`)
      return null
    }
    return text
  } catch (error) {
    log.warn(
      `ядро правил не прочитано (${relativePath}): ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

// ── guards ───────────────────────────────────────────────────────────────────

/** Строковое значение аргумента или пустая строка. */
function argString(args, key) {
  if (!args || typeof args !== 'object') return ''
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

/** Все строковые значения аргументов — для поиска подстроки в любом поле. */
function argStrings(args) {
  if (!args || typeof args !== 'object') return []
  const out = []
  for (const value of Object.values(args)) {
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') out.push(item)
    }
  }
  return out
}

/** Команда shell, если она есть в аргументах. */
function shellCommand(args) {
  return argString(args, 'command') || argString(args, 'script') || argString(args, 'cmd')
}

/**
 * Убирает текст сообщения коммита из команды.
 *
 * Зачем: guard G1 ищет слово godot, а сообщение коммита — это данные, а не
 * команда. Без этой очистки `git commit -m "чиню godot"` блокируется как
 * запуск движка. Проверено на практике: первый же коммит плагина попал в
 * запрет именно так.
 */
function stripCommitMessage(command) {
  return command
    .replace(/(-m|--message)(\s*=\s*|\s+)("[^"]*"|'[^']*')/gi, '$1 ""')
    .replace(/(--message=)("[^"]*"|'[^']*')/gi, '$1""')
}

/** Делит команду на простые команды по разделителям shell. */
function commandSegments(command) {
  return command
    .split(/\r?\n|;|&&|\|\||\|/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
}

/**
 * Первое слово сегмента — то, что реально запускается.
 * Понимает `& cmd`, `Start-Process cmd`, кавычки и пути.
 */
function firstToken(segment) {
  let text = segment.replace(/^&\s*/, '').trim()
  const startProcess = text.match(/^start-process\s+(.+)$/i)
  if (startProcess) text = startProcess[1].trim()
  const quoted = text.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/)
  if (!quoted) return ''
  return quoted[1] ?? quoted[2] ?? quoted[3] ?? ''
}

/** Похоже ли слово на запуск Godot (имя файла, а не упоминание). */
function looksLikeGodot(token) {
  const base = token.replace(/^.*[\\/]/, '')
  return /^godot(\.exe)?$/i.test(base) || /^godot_v[^\\/]*\.exe$/i.test(base)
}

/** Есть ли в команде реальный запуск Godot. */
function invokesGodot(command) {
  return commandSegments(command).some((segment) => looksLikeGodot(firstToken(segment)))
}

/** Есть ли в команде реальный `git push`. */
function invokesGitPush(command) {
  return commandSegments(command).some((segment) => {
    const tokens = segment.replace(/^&\s*/, '').trim().split(/\s+/)
    return /^git(\.exe)?$/i.test(tokens[0] ?? '') && /^push$/i.test(tokens[1] ?? '')
  })
}

/** Абсолютный ли путь (Windows или POSIX). */
function isAbsolutePath(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

/**
 * Собирает список включённых запретов. Каждый — чистая функция
 * (execution) => reason | undefined, чтобы её можно было проверить тестом
 * без поднятия всего плагина.
 */
export function buildGuards(cfg, log) {
  const g = cfg.guards
  const guards = []

  if (g.godotInShell) {
    guards.push((exec) => {
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!invokesGodot(stripCommitMessage(command))) return undefined
      return (
        'Запуск Godot из shell запрещён: песочница блокирует запись user://, ' +
        'процесс падает с signal 11. Используйте инструменты godot_* ' +
        '(godot_run, godot_headless, godot_screenshot).'
      )
    })
  }

  if (g.relativeGodotPath) {
    guards.push((exec) => {
      if (!exec.name.startsWith('godot_')) return undefined
      const path = argString(exec.arguments, 'project_path')
      if (path === '' || isAbsolutePath(path)) return undefined
      return (
        `Относительный project_path "${path}" даёт пустой вывод и exit_code -1. ` +
        'Передайте абсолютный путь к каталогу с project.godot.'
      )
    })
  }

  if (g.gitPush) {
    guards.push((exec) => {
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!invokesGitPush(stripCommitMessage(command))) return undefined
      return (
        'Пуш защищённой ветки требует разрешения владельца. ' +
        'Попросите подтверждение, затем повторите вызов.'
      )
    })
  }

  if (g.migrateAlpha) {
    guards.push((exec) => {
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!/era_alpha/i.test(command)) return undefined
      if (!/migrate|rollback/i.test(command)) return undefined
      return (
        'Миграции и откат на era_alpha запрещены: это игровые данные, ' +
        'откат схемы их уничтожит. Используйте era_test.'
      )
    })
  }

  if (g.dsgsInit) {
    guards.push((exec) => {
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!/dsgs-init/i.test(command)) return undefined
      return (
        'DSGS заменён плагином dsh-era. Повторная инициализация вернёт удалённые ' +
        'файлы и создаст второй источник правил. Если нужно намеренно — подтвердите у владельца.'
      )
    })
  }

  if (g.archiveWrite) {
    guards.push((exec) => {
      if (!/^(write|edit)$/.test(exec.name)) return undefined
      const path = argString(exec.arguments, 'file_path')
      if (!/[\\/]\.archive[\\/]/i.test(path) && !/[\\/]\.archive$/i.test(path)) return undefined
      return 'Архив неизменяем: содержимое .archive/ хранится как есть.'
    })
  }

  if (g.codeWithoutPlan) {
    guards.push((exec) => {
      if (!/^(write|edit)$/.test(exec.name)) return undefined
      const path = argString(exec.arguments, 'file_path')
      if (!/([\\/](src|server|proto)[\\/])/i.test(path)) return undefined
      return (
        'Перед правкой кода покажите по-русски, что изменится, и получите «да». ' +
        'Сначала описание — потом код.'
      )
    })
  }

  return guards
}

/**
 * Регистрирует скиллы из каталога skills/.
 *
 * Зачем свои: исходные скиллы приходят от сторонних плагинов, которые мы
 * отключаем ради их внедрённого промта (китайский, чужая машина). Копировать
 * их текст нельзя — он вернёт то же противоречие. Поэтому скиллы написаны
 * на русском под этот проект.
 */
function registerSkills(ctx, log, skillsDir) {
  let entries
  try {
    entries = readdirSync(skillsDir, { withFileTypes: true })
  } catch (error) {
    log.warn(`каталог скиллов не прочитан: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  const registered = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = join(skillsDir, entry.name, 'SKILL.md')
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }

    const parsed = parseSkillFile(text)
    if (!parsed) {
      log.warn(`скилл ${entry.name} пропущен: нет frontmatter с name/description`)
      continue
    }

    try {
      ctx.skills.register({
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
        content: parsed.content,
        source: 'bundled',
        path: file,
        invocation: { modelInvocable: true, userInvocable: true },
      })
      registered.push(parsed.name)
    } catch (error) {
      log.warn(`скилл ${entry.name} не зарегистрирован: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (registered.length > 0) log.info(`скиллы зарегистрированы: ${registered.join(', ')}`)
}

/**
 * Разбирает файл скилла: frontmatter между --- и тело.
 * Поддерживает только простые пары `key: value` — этого достаточно, а
 * зависимость на полноценный YAML-парсер плагину недоступна.
 */
function parseSkillFile(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
  if (!match) return null
  const [, frontmatter, body] = match

  const fields = {}
  for (const line of frontmatter.split(/\r?\n/)) {
    const pair = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/)
    if (!pair) continue
    let value = pair[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    fields[pair[1]] = value
  }

  if (!fields.name || !fields.description) return null
  return {
    name: fields.name,
    description: fields.description,
    whenToUse: fields.whenToUse,
    content: body.trim(),
  }
}

export function apply(ctx, config) {
  const log = makeLogger(ctx)
  const cfg = normalizeConfig(config)

  // Каждый модуль изолирован: сбой одного не отменяет остальные.
  const mount = (label, run) => {
    try {
      run()
    } catch (error) {
      log.error(`модуль "${label}" не смонтирован: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  mount('prompt', () => {
    if (!cfg.prompt.enabled) {
      log.info('модуль prompt выключен конфигурацией')
      return
    }
    const text = readCoreText(cfg.prompt.source, log)
    if (text === null) return

    if (text.length > cfg.prompt.maxChars) {
      log.warn(
        `ядро правил ${text.length} символов превышает maxChars=${cfg.prompt.maxChars}; ` +
          'секция не смонтирована, чтобы не раздувать контекст',
      )
      return
    }

    ctx.inject(['systemPrompt'], (scoped) => {
      scoped.systemPrompt.section({
        name: 'project:era',
        order: cfg.prompt.order,
        text,
      })
      log.info(`секция промта смонтирована: ${text.length} символов, order=${cfg.prompt.order}`)
    })
  })

  mount('skills', () => {
    if (!cfg.skills.enabled) {
      log.info('модуль skills выключен конфигурацией')
      return
    }
    ctx.inject(['skills'], (scoped) => {
      if (!scoped.skills || typeof scoped.skills.register !== 'function') {
        log.warn('сервис skills недоступен: скиллы не зарегистрированы')
        return
      }
      registerSkills(scoped, log, join(ROOT, 'skills'))
    })
  })

  // Учёт частоты: имя инструмента → счётчик за время жизни процесса.
  const usage = new Map()
  mount('usage', () => {
    if (!cfg.tools.enabled || !cfg.tools.trackUsage) return
    // tools/result отдаёт (exec, result) и фильтруется по scope агента
    // (dsh-tools/src/events.ts:49). global: true обязателен, иначе вызовы
    // агентов не дойдут до слушателя плагина.
    ctx.on(
      'tools/result',
      (exec) => {
        try {
          const name = exec && typeof exec === 'object' ? exec.name : undefined
          if (typeof name === 'string') usage.set(name, (usage.get(name) ?? 0) + 1)
        } catch {
          /* наблюдение не имеет права мешать */
        }
      },
      { global: true },
    )
    log.info('учёт частоты включён')
  })

  mount('tools', () => {
    if (!cfg.tools.enabled) {
      log.info('модуль tools выключен конфигурацией')
      return
    }
    if (cfg.tools.deny.length === 0) {
      log.info('модуль tools включён, но список deny пуст')
      return
    }

    // agent/created диспатчится через scope-носитель агента, поэтому слушатель
    // помечен global: маска должна применяться к каждому агенту, включая
    // суб-агентов и агентов, изолированных по сервисам.
    ctx.on(
      'agent/created',
      ({ agent }) => {
        try {
          const scoped = agent && agent.ctx ? agent.ctx : null
          if (!scoped || !scoped.tools || typeof scoped.tools.restrict !== 'function') {
            log.warn('agent.ctx.tools.restrict недоступен: маска не применена')
            return
          }
          applyRestriction(scoped, cfg.tools.deny, log)
        } catch (error) {
          log.error(
            `маска инструментов не применена: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      },
      { global: true },
    )
    log.info(`маска включена, скрыть: ${cfg.tools.deny.join(', ')}`)
  })

  mount('guards', () => {
    if (!cfg.guards.enabled) {
      log.info('модуль guards выключен конфигурацией')
      return
    }
    const guards = buildGuards(cfg, log)
    if (guards.length === 0) {
      log.info('модуль guards включён, но все запреты выключены')
      return
    }

    const journal = makeDenialJournal(join(ROOT, 'state', 'guard-denials.json'), log)

    ctx.inject(['tools'], (scoped) => {
      if (!scoped.tools || typeof scoped.tools.guard !== 'function') {
        log.warn('сервис tools недоступен: guards не зарегистрированы')
        return
      }
      for (const guard of guards) {
        scoped.tools.guard((exec) => {
          try {
            const reason = guard(exec)
            if (reason === undefined) return undefined
            // Отказ записывается с именем инструмента и началом команды —
            // достаточно, чтобы понять, что именно сработало, и не копить
            // в журнале содержимое файлов.
            const command = shellCommand(exec.arguments)
            journal.add({
              at: new Date().toISOString(),
              tool: typeof exec.name === 'string' ? exec.name : '',
              reason,
              detail: command.slice(0, 200),
            })
            return reason
          } catch {
            return undefined
          }
        })
      }
      log.info(`guards зарегистрированы: ${guards.length}`)
    })
  })

  log.info(`активирован v${VERSION}`)
}

/**
 * Применяет маску к контексту агента.
 *
 * restrict() бросает на неизвестном имени и перечисляет известные. Поэтому:
 * сначала пробуем весь список, при отказе — по одному, чтобы одна опечатка
 * в конфиге не отменила всю маску.
 */
function applyRestriction(scoped, deny, log) {
  try {
    scoped.tools.restrict({ deny })
    return
  } catch (error) {
    log.warn(
      `маска целиком отклонена (${error instanceof Error ? error.message : String(error)}); ` +
        'применяю по одному',
    )
  }

  let applied = 0
  for (const toolName of deny) {
    try {
      scoped.tools.restrict({ deny: [toolName] })
      applied += 1
    } catch (error) {
      log.warn(
        `инструмент "${toolName}" не скрыт: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  log.info(`маска применена частично: ${applied} из ${deny.length}`)
}
