/**
 * dsh-era — рабочая среда проекта для DeepSeek Harness.
 * ======================================================
 * Один Host-плагин, который заменяет DSGS и godot-bridge:
 * правила проекта в системном промте, маска инструментов, guards,
 * свой Godot-слой, документация, спринт, асинхронный режим.
 *
 * ТЗ: docs/SPEC-dsh-era-plugin.md (v3, 2026-12-11).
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
 * Состояние: задача 1 из §17 ТЗ — скелет, конфигурация, установка.
 * Реализовано: активация, разбор конфигурации, чтение ядра правил, секция промта
 * (выключена по умолчанию). Маска инструментов — задача 3, guards — задача 5.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-era'

/** Версия для лога активации; дублирует package.json намеренно (плагин не читает свой манифест). */
const VERSION = '0.1.0'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Значения по умолчанию — безопасные: при пустом config плагин ничего не меняет
 * в поведении сессии. Каждый модуль включается отдельным флагом.
 */
const DEFAULTS = {
  prompt: { enabled: false, order: 560, maxChars: 8000, source: 'rules/core.md' },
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
 * поле имеет значение нужного типа. Неизвестные поля сохраняются — их читают
 * модули, которых ещё нет (маска, guards, спринт).
 */
function normalizeConfig(config) {
  const c = config && typeof config === 'object' ? config : {}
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
    tools: {
      enabled: bool(tools.enabled, DEFAULTS.tools.enabled),
      deny: list(tools.deny, DEFAULTS.tools.deny),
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
  }
  return { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') }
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

  mount('tools', () => {
    if (!cfg.tools.enabled) {
      log.info('модуль tools выключен конфигурацией')
      return
    }
    // Задача 3 ТЗ: маска через agent.ctx.tools.restrict() в agent/created.
    log.info(`модуль tools запрошен, скрыть: ${cfg.tools.deny.join(', ') || '(пусто)'}`)
  })

  mount('guards', () => {
    if (!cfg.guards.enabled) {
      log.info('модуль guards выключен конфигурацией')
      return
    }
    // Задача 5 ТЗ: ctx.tools.guard() для G1–G7.
    log.info('модуль guards запрошен (реализация — задача 5)')
  })

  log.info(`активирован v${VERSION}`)
}
