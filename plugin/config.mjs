/**
 * Конфигурация плагина: значения по умолчанию и нормализация.
 *
 * Схема `Config` намеренно не объявляется: связанный бандл не видит
 * `@deepseek-ai/schemastery`, а загрузчик вызывает схему как функцию.
 * Поэтому значения по умолчанию и проверка типов живут здесь.
 *
 * Принцип: при пустом config плагин ничего не меняет в поведении сессии.
 * Каждый модуль включается отдельным флагом.
 */

/** Инструмент PTC-режима: restrict() отказывается его принимать. */
export const RESERVED_TOOL = 'run_code'

export const DEFAULTS = {
  prompt: { enabled: false, order: 560, maxChars: 8000, source: 'rules/core.md' },
  skills: { enabled: false },
  commands: { enabled: false },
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
    // Код правит исполнитель (локальная модель). Облачная модель —
    // директор: ставит задачу и принимает результат. Флаг выключен по
    // умолчанию: правка кода самим директором иногда нужна, и включать
    // запрет должен человек, а не плагин за него.
    codeByDirector: false,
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
    // Адрес и скрипт локального сервера. Пусто — маршрутизация на локальную
    // не работает, и плагин скажет это прямо, а не подменит молча облаком.
    localBaseUrl: '',
    localContext: 0,
    serverScript: '',
    serverAction: 'iq3-64k',
    stopAction: 'stop',
    // Остановка может жить в отдельном файле: запуск — пакетный файл с окном
    // монитора, остановка — скрипт с параметром действия.
    stopScript: '',
    // Сколько ждать загрузки модели. 35 миллиардов параметров на 256K
    // контекста грузятся минуты: прежние 10 секунд давали ложный отказ.
    startTimeoutMs: 360000,
  },
  godot: { enabled: false, projectPath: '', executable: '', mcpReady: true },
  docs: {
    root: 'design/gdd',
    index: 'design/gdd/INDEX.md',
    build: 'design/gdd/GDD.md',
    pdf: true,
    buildOnSessionClose: true,
    readerAgent: false,
  },
  // Свой файл, а не production/roadmap.yaml: по этому пути в проекте уже
  // лежит дорожная карта другого формата (этапы → шаги), которую читают
  // tools/render-roadmap.mjs и tools/check-state.mjs. Совпадение путей при
  // разных форматах давало уверенный неверный ответ «задач: 0».
  sprint: { file: 'production/sprint.yaml', pendingFile: 'docs/DECISIONS-PENDING.md' },
  memory: {
    journal: '.agents/journal',
    state: 'STATE.md',
    plan: 'docs/PLAN.md',
    // Чекпоинт сессии: файл, из которого следующий запуск продолжает, если
    // сессия оборвалась. Отдельно от STATE.md: STATE — «где мы» для человека
    // и для промта, чекпоинт — «на чём остановились» для продолжения работы.
    checkpoint: 'production/session-state/active.md',
  },
  init: { skeleton: true, importMerge: true },
  // Разбор скриншотов игры локальной vision-моделью (скилл `ui-check`).
  // Отдельный блок, а не часть `models`: это не роль маршрутизации, а
  // отдельная модель для картинок, и путать их — значит отправлять картинки
  // текстовой модели, которая ответит «не вижу изображения».
  vision: {
    model: 'qwen2.5vl:3b',
    url: 'http://127.0.0.1:11434',
    screenshots: 'docs/screenshots',
  },
  page: { enabled: false },
}

/**
 * Приводит конфигурацию к предсказуемому виду: каждый блок существует, каждое
 * поле имеет значение нужного типа. Неизвестные поля сохраняются.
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
  const commands = block(c.commands, DEFAULTS.commands)
  const tools = block(c.tools, DEFAULTS.tools)
  const guards = block(c.guards, DEFAULTS.guards)
  const models = block(c.models, DEFAULTS.models)
  const godot = block(c.godot, DEFAULTS.godot)
  const docs = block(c.docs, DEFAULTS.docs)
  const sprint = block(c.sprint, DEFAULTS.sprint)
  const memory = block(c.memory, DEFAULTS.memory)
  const init = block(c.init, DEFAULTS.init)
  const vision = block(c.vision, DEFAULTS.vision)
  const page = block(c.page, DEFAULTS.page)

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
    commands: {
      enabled: bool(commands.enabled, DEFAULTS.commands.enabled),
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
      codeByDirector: bool(guards.codeByDirector, DEFAULTS.guards.codeByDirector),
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
      localBaseUrl: str(models.localBaseUrl, DEFAULTS.models.localBaseUrl),
      localContext: num(models.localContext, DEFAULTS.models.localContext),
      serverScript: str(models.serverScript, DEFAULTS.models.serverScript),
      serverAction: str(models.serverAction, DEFAULTS.models.serverAction),
      stopAction: str(models.stopAction, DEFAULTS.models.stopAction),
      stopScript: str(models.stopScript, DEFAULTS.models.stopScript),
      startTimeoutMs: num(models.startTimeoutMs, DEFAULTS.models.startTimeoutMs),
    },
    godot: {
      enabled: bool(godot.enabled, DEFAULTS.godot.enabled),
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
      checkpoint: str(memory.checkpoint, DEFAULTS.memory.checkpoint),
    },
    init: {
      skeleton: bool(init.skeleton, DEFAULTS.init.skeleton),
      importMerge: bool(init.importMerge, DEFAULTS.init.importMerge),
    },
    vision: {
      model: str(vision.model, DEFAULTS.vision.model),
      url: str(vision.url, DEFAULTS.vision.url),
      screenshots: str(vision.screenshots, DEFAULTS.vision.screenshots),
    },
    page: {
      enabled: bool(page.enabled, DEFAULTS.page.enabled),
    },
  }
}
