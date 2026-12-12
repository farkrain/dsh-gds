/**
 * Данные для страницы настроек: четыре вкладки (ТЗ §9).
 *
 *   Обзор        — этап, спринт, ждёт решения, блокеры, расхождения;
 *   Возможности  — инструменты, скиллы, плагины с частотой за 30 дней;
 *   Правила      — тумблеры guards с журналом срабатываний;
 *   Модели       — роли, маршрутизация, состояние сервера.
 *
 * Модуль только собирает данные. Он ничего не рисует и ничего не меняет:
 * это позволяет проверять содержимое страницы тестами, не поднимая браузер,
 * и не тащит React в host-часть.
 *
 * Источники — те же файлы, что читают команды. Если страница показывала бы
 * своё, это была бы ещё одна переинициализация: два места про одно и то же.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { listFragments } from './docs.mjs'
import { checkDrift, readAllJournals, readIndexText } from './drift.mjs'
import {
  GUARD_TITLES,
  LIVE_GUARDS,
  PENDING_SCOPES,
  effectiveGuards,
  effectiveLocalFirst,
  pendingChanges,
} from './live.mjs'
import { listJournals, parseJournal, readPlan, readJournal } from './memory.mjs'
import { ROLE_TITLES, describeRoles, isLocal, resolveRoles, serverStatus } from './models.mjs'
import { readPending } from './pending.mjs'
import { detectGaps } from './scan.mjs'
import { allTasks, checkGraph, readRoadmap, readyTasks, sprintSummary } from './sprint.mjs'
import { countInWindow, readUsage, usageReport } from './usage.mjs'

/** Четыре вкладки в порядке показа. */
export const TABS = ['overview', 'capabilities', 'rules', 'models']

/** Названия вкладок. */
export const TAB_TITLES = {
  overview: 'Обзор',
  capabilities: 'Возможности',
  rules: 'Правила',
  models: 'Модели',
}

/** Что нельзя переключить без перезагрузки, и почему. */
export const RESTART_REQUIRED = {
  prompt: 'секция промта монтируется при активации плагина',
  skills: 'скиллы регистрируются при активации плагина',
  commands: 'команды регистрируются при активации плагина',
  tools: 'маска инструментов ставится при активации плагина',
  godot: 'Godot-инструменты регистрируются при активации плагина',
  docs: 'сборка документации включается при активации плагина',
}

/**
 * Названия модулей для переключателей вкладки «Возможности».
 *
 * Без жаргона: «маска инструментов» и «системный промт» понятны автору
 * плагина и непонятны читателю. Здесь то же самое обычными словами —
 * смысл не меняется, порог входа падает.
 */
export const MODULE_TITLES = {
  prompt: 'Правила в запросе к модели',
  skills: 'Навыки (скиллы)',
  commands: 'Команды',
  tools: 'Доступные инструменты',
  godot: 'Godot-инструменты',
  docs: 'Сборка документации',
}

/**
 * Вкладка «Обзор»: где мы, что в работе, что ждёт решения.
 *
 * Все данные уже есть в файлах проекта. Ничего не считается заново —
 * иначе страница и `/sprint` начали бы расходиться.
 */
export function overviewTab(ctx) {
  const { cwd, cfg } = ctx

  // Несколько открытых проектов — страница показывает один. Молчать об этом
  // нельзя: человек увидит «нет файла плана» на проекте, где план есть, и
  // решит, что сломан плагин. Найдено на живой машине: две сессии с разными
  // каталогами, страница показывала чужую.
  const otherCwds = (() => {
    if (typeof ctx.sessionCwds !== 'function') return []
    try {
      return ctx.sessionCwds().filter((path) => path !== cwd)
    } catch {
      return []
    }
  })()
  const multiNote =
    otherCwds.length === 0
      ? []
      : [
          `открыто несколько проектов: страница показывает ${cwd}; ещё ${otherCwds.join(', ')}`,
        ]

  // Пустой каталог — не «нет плана», а «неизвестно, где искать». Разные вещи
  // должны звучать по-разному: иначе на живом проекте страница сообщает
  // «нет файла плана», и это выглядит как поломка проекта.
  if (typeof cwd !== 'string' || cwd === '') {
    return {
      stage: '',
      sprint: null,
      pending: [],
      blockers: [],
      drift: null,
      gaps: [],
      problems: ['каталог сессии не определён: страница не знает, какой проект читать'],
      cwdKnown: false,
    }
  }

  const sprintPath = resolve(cwd, cfg.sprint.file)
  const read = readRoadmap(sprintPath)

  const result = {
    stage: '',
    sprint: null,
    pending: [],
    blockers: [],
    drift: null,
    gaps: [],
    problems: [...multiNote],
    cwdKnown: true,
  }

  // Чего не хватает — проверка наличия файлов, без обхода проекта.
  // Заменяет хук `detect-gaps` из DSGS.
  result.gaps = detectGaps(cwd, cfg)

  if (!read.ok) {
    result.problems.push(read.reason)
    return result
  }

  const summary = sprintSummary(read.data)
  const ready = readyTasks(read.data)
  result.sprint = {
    epics: summary.epics,
    stories: summary.stories,
    tasks: summary.tasks,
    active: summary.active,
    done: summary.counts.done,
    doing: summary.counts.doing,
    todo: summary.counts.todo,
    blocked: summary.counts.blocked,
    dropped: summary.counts.dropped,
    percent: summary.done,
    next: summary.next === null ? null : { id: summary.next.id, title: summary.next.title },
    ready: ready.slice(0, 5).map((task) => ({ id: task.id, title: task.title })),
    readyTotal: ready.length,
  }

  const pending = readPending(resolve(cwd, cfg.sprint.pendingFile))
  if (pending.ok) {
    result.pending = pending.awaiting.slice(0, 8).map((item) => ({
      id: item.id,
      question: item.question,
      depends: item.depends,
    }))
  }

  result.blockers = (read.data.blockers ?? [])
    .filter((item) => item?.resolved !== true)
    .slice(0, 8)
    .map((item) => ({ id: item.id ?? '', title: item.title ?? '', blocks: item.blocks ?? [] }))

  // Расхождения — те же пять типов, что у /drift.
  const docsRoot = resolve(cwd, cfg.docs.root)
  const journals = readAllJournals(resolve(cwd, cfg.memory.journal), parseJournal)
  const statePath = resolve(cwd, cfg.memory.state)

  const docFragments = []
  for (const file of listFragments(docsRoot)) {
    try {
      docFragments.push({ file, text: readFileSync(join(docsRoot, file), 'utf8') })
    } catch {
      /* непрочитанный фрагмент назовёт проверка индекса */
    }
  }

  const drift = checkDrift({
    plan: readPlan(resolve(cwd, cfg.memory.plan)),
    sprint: read.data,
    stateText: existsSync(statePath) ? readFileSync(statePath, 'utf8') : '',
    docsRoot,
    indexText: readIndexText(docsRoot) ?? '',
    listFragments: () => listFragments(docsRoot),
    projectRoot: cwd,
    docFragments,
    journalEntries: journals.entries,
    journalAvailable: journals.ok,
  })

  result.drift = {
    ok: drift.ok,
    errors: drift.errors,
    warnings: drift.warnings,
    byKind: drift.byKind,
    findings: drift.findings.slice(0, 10),
  }

  // Этап — из STATE.md, если он есть: там его пишет человек.
  if (existsSync(statePath)) {
    try {
      const text = readFileSync(statePath, 'utf8')
      const match = /## Этап\s*\n+([^\n#]+)/.exec(text)
      if (match !== null) {
        const value = match[1].trim()
        if (value !== '' && value !== '_не указан_') result.stage = value
      }
    } catch {
      /* этап не прочитан — не беда */
    }
  }

  return result
}

/**
 * Вкладка «Возможности»: инструменты, скиллы, плагины с частотой.
 *
 * `known` приходит снаружи: host-часть знает, что зарегистрировано, а этот
 * модуль не должен угадывать.
 *
 * Тумблеры модулей (промт, скиллы, команды, маска, Godot, документация)
 * пишут отложенное желание: применится при следующей активации плагина.
 * Это ТЗ §9 («тумблеры + частота») без обмана: страница говорит, когда
 * именно переключение вступит в силу.
 */
export function capabilitiesTab(ctx, known, live) {
  const usage = readUsage(ctx.usagePath)

  const tools = usageReport(usage, known?.tools ?? {})
  const skills = usageReport(usage, known?.skills ?? {})
  const plugins = (known?.plugins ?? []).map((item) => ({
    name: item.name,
    enabled: item.enabled !== false,
    note: item.note ?? '',
  }))

  const unused = [...tools, ...skills].filter((row) => row.enabled && row.window === 0)
  const rarely = [...tools, ...skills].filter((row) => row.enabled && row.window > 0 && row.window <= 2)

  // Модули: текущее состояние из конфигурации (с учётом отложенного).
  const modules = PENDING_SCOPES.map((scope) => ({
    scope,
    title: MODULE_TITLES[scope] ?? scope,
    enabled: ctx.cfg?.[scope]?.enabled === true,
    why: RESTART_REQUIRED[scope] ?? '',
  }))

  return {
    tools,
    skills,
    plugins,
    modules,
    pending: pendingChanges(ctx.cfg, live),
    windowDays: 30,
    // Учёт частоты — отдельный флаг. Без него все счётчики нулевые, и
    // «не использовались» было бы утверждением о нужности, основанным на
    // отсутствии данных. Страница обязана различать «ноль» и «не считали».
    usageEnabled: ctx.cfg?.tools?.trackUsage === true,
    unused: unused.map((row) => row.name),
    rarely: rarely.map((row) => row.name),
  }
}

/**
 * Вкладка «Правила»: тумблеры и журнал срабатываний.
 *
 * Журнал читается из файла, который пишет guard-механизм: если читать из
 * памяти, после перезапуска журнал выглядел бы пустым, хотя отказы были.
 *
 * `rulesText` — содержимое ядра правил: ТЗ §9 требует предпросмотр и счётчик
 * символов, потому что размер секции промта прямо влияет на стоимость запроса.
 */
export function rulesTab(ctx, live, journal, rulesText) {
  const guards = effectiveGuards(ctx.cfg, live)
  const rows = LIVE_GUARDS.map((key) => ({
    key,
    title: GUARD_TITLES[key]?.title ?? key,
    what: GUARD_TITLES[key]?.what ?? '',
    enabled: guards[key] === true,
  }))

  const all = Array.isArray(journal) ? journal : []
  const denials = all.slice(-30).reverse()
  const text = typeof rulesText === 'string' ? rulesText : ''

  return {
    guards: rows,
    // Включён ли модуль запретов целиком. Если нет, ни один тумблер ничего
    // не изменит — страница обязана сказать это, а не делать вид, что
    // переключение сработало.
    guardsEnabled: ctx.cfg?.guards?.enabled === true,
    denials,
    // Сколько всего в журнале: иначе «30» читается как «ровно тридцать»,
    // хотя на диске может быть двести.
    denialsTotal: all.length,
    rules: {
      chars: text.length,
      // Токены считаем грубо: для русского примерно один токен на два символа.
      // Точный счётчик дал бы ложную точность — токенизатор другой модели.
      approxTokens: Math.ceil(text.length / 2),
      preview: text.length > 1200 ? `${text.slice(0, 1200)}…` : text,
    },
    // Правила, которые нельзя переключить на ходу, показываются отдельно:
    // сделать тумблер, который врёт, хуже, чем не сделать его вовсе.
    restartRequired: RESTART_REQUIRED,
  }
}

/**
 * Вкладка «Модели»: роли, маршрут, сервер, пресеты.
 *
 * `server` передаётся готовым: проверка сервера — сетевой запрос, и страница
 * не должна ждать его при отрисовке. Вызывающий решает, когда проверить.
 *
 * `presets` — состав агента. Пресет задаёт, какие инструменты видит модель,
 * то есть прямо влияет и на цену запроса, и на то, что агент умеет. Список
 * берётся у реестра: там же видно, сломан ли пресет при активации.
 */
export function modelsTab(ctx, live, server, presets) {
  const roles = resolveRoles(ctx.cfg.models)
  const rows = Object.entries(ROLE_TITLES).map(([role, title]) => {
    const item = roles[role]
    return {
      role,
      title,
      model: item.ref === null ? '' : `${item.provider}/${item.model}`,
      local: item.ref === null ? false : isLocal(item.provider),
      sameAsExecutor: role === 'reviewer' && roles.sameReviewer,
    }
  })

  const localBaseUrl = String(ctx.cfg.models.localBaseUrl ?? '')
  const serverScript = String(ctx.cfg.models.serverScript ?? '')

  return {
    roles: rows,
    localFirst: effectiveLocalFirst(ctx.cfg, live),
    localBaseUrl,
    localContext: Number(ctx.cfg.models.localContext ?? 0),
    serverScript,
    // Готовое состояние: адрес, модель, контекст, ошибка. Клиент не должен
    // показывать сырой текст ошибки Node — он показывает это поле.
    server: server ?? { up: false, model: '', context: 0, error: 'не проверялся' },
    presets: Array.isArray(presets) ? presets : [],
    description: describeRoles(ctx.cfg),
  }
}

/**
 * Полный снимок страницы: все четыре вкладки сразу.
 *
 * Один вызов вместо четырёх: страница открывается один раз, и четыре
 * отдельных запроса давали бы четыре разных момента времени — то есть
 * расходящиеся числа на одном экране.
 */
export async function snapshot(ctx, options = {}) {
  const live = options.live ?? { guards: {}, models: {}, pending: {} }
  const known = options.known ?? {}
  const journal = options.journal ?? []

  let server = options.server
  if (server === undefined) {
    server = await serverStatus(ctx.cfg?.models?.localBaseUrl)
  }

  return {
    tabs: TABS.map((key) => ({ key, title: TAB_TITLES[key] })),
    overview: overviewTab(ctx),
    capabilities: capabilitiesTab(ctx, known, live),
    rules: rulesTab(ctx, live, journal, options.rulesText ?? ''),
    models: modelsTab(ctx, live, server, options.presets),
    updated: new Date().toISOString(),
    // Включена ли страница в конфигурации. Маршрут регистрируется всегда,
    // поэтому при выключенном флаге страница получает не 404, а честный
    // ответ «выключено» с указанием, что включить.
    pageEnabled: ctx.cfg?.page?.enabled === true,
  }
}

/**
 * Что можно переключить, а что нет.
 *
 * Нужно и странице, и тестам: без этого списка страница показала бы тумблер
 * на секцию промта, который ничего не делает.
 */
export function capabilitiesPolicy() {
  return {
    live: [...LIVE_GUARDS, 'localFirst'],
    restartRequired: Object.keys(RESTART_REQUIRED),
  }
}
