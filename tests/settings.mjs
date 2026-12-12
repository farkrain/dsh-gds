/**
 * Тесты страницы настроек: живые флаги, учёт частоты, данные четырёх вкладок.
 *
 * Главное, что проверяется: тумблер действительно меняет поведение. Именно
 * здесь ошибка выглядит как «интерфейс не работает», хотя на деле флаг
 * читается не в том месте — при сборке, а не при вызове.
 *
 * Запуск: node tests/settings.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openAsar } from './_asar.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Список токенов темы установленного DSH.
 *
 * Читается из `app.asar`: другого способа узнать имена без запущенного
 * браузера нет. Пустое множество означает «установка не найдена» — тогда
 * проверка честно пропускается, а не притворяется пройденной.
 */
function themeTokens() {
  const tokens = new Set()
  const asar = openAsar()
  if (asar === null) return tokens

  try {
    asar.walk((node, path) => {
      if (!/\.css$/.test(path)) return
      if (node.unpacked || node.offset === undefined) return
      const text = asar.read(path)
      if (text === null) return
      for (const match of text.matchAll(/--dsw-[a-z0-9-]+/g)) tokens.add(match[0])
    }, 'dsh')
  } finally {
    asar.close()
  }

  return tokens
}

import { normalizeConfig } from '../plugin/config.mjs'
import {
  TABS,
  TAB_TITLES,
  capabilitiesPolicy,
  capabilitiesTab,
  modelsTab,
  overviewTab,
  rulesTab,
  snapshot,
} from '../plugin/dashboard.mjs'
import { buildGuards } from '../plugin/guards.mjs'
import {
  GUARD_TITLES,
  LIVE_GUARDS,
  PENDING_SCOPES,
  applyPending,
  effectiveGuards,
  effectiveLocalFirst,
  emptyLive,
  liveFile,
  pendingChanges,
  readLive,
  toggleGuard,
  toggleLocalFirst,
  togglePending,
  writeLive,
} from '../plugin/live.mjs'
import { API_PREFIX, describeRegistered, makeHandler, nodeHandler, readDenialJournal } from '../plugin/page.mjs'
import { countInWindow, emptyUsage, makeCounter, markUsage, readUsage, usageFile, usageReport } from '../plugin/usage.mjs'

let failures = 0
let passed = 0
async function check(label, run) {
  try {
    await run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-settings-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

let counter = 0
function tempDir() {
  counter += 1
  const dir = join(tmp, `case-${counter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Полный проект: план, спринт, решения, состояние. */
function makeProject() {
  const dir = tempDir()
  mkdirSync(join(dir, 'production'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  mkdirSync(join(dir, 'design', 'gdd', 'systems'), { recursive: true })

  writeFileSync(
    join(dir, 'production', 'sprint.yaml'),
    [
      'version: 1',
      "updated: ''",
      'epics:',
      '  - id: EP-01',
      '    title: Основа',
      '    status: active',
      '    stories:',
      '      - id: ST-01',
      '        title: Ядро',
      '        status: active',
      '        tasks:',
      '          - id: T-01',
      '            title: Каркас',
      '            status: done',
      '          - id: T-02',
      '            title: Формула',
      '            status: todo',
      'blockers:',
      '  - id: B-01',
      '    title: нет решения',
      '    blocks: [T-02]',
      '    resolved: false',
      'log: []',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(dir, 'docs', 'DECISIONS-PENDING.md'),
    [
      '## Ждут ответа',
      '',
      '| ID | Дата | Вопрос | Варианты | Что зависит |',
      '|---|---|---|---|---|',
      '| В-01 | 2026-12-12 | Какой урон | 10 / 15 | T-02 |',
      '',
      '## Закрытые',
      '',
      '| ID | Дата | Вопрос | Решение |',
      '|---|---|---|---|',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(join(dir, 'docs', 'PLAN.md'), '| ID | Задача | Зачем | Статус |\n|---|---|---|---|\n| PL-01 | Основа | Надо | active |\n', 'utf8')
  writeFileSync(join(dir, 'STATE.md'), '# Где мы\n\n## Этап\n\nпре-продакшен\n', 'utf8')
  writeFileSync(join(dir, 'design', 'gdd', 'INDEX.md'), '# Индекс\n', 'utf8')

  return dir
}

function cfgFor() {
  return normalizeConfig({
    guards: {
      enabled: true,
      godotInShell: true,
      relativeGodotPath: true,
      gitPush: true,
      migrateAlpha: false,
      dsgsInit: true,
      archiveWrite: true,
      codeWithoutPlan: false,
    },
    models: {
      director: 'plusvibe/deepseek',
      executor: 'strata-iq3/qwen4',
      localFirst: true,
      localBaseUrl: '',
    },
  })
}

// ── живые флаги ──────────────────────────────────────────────────────────────

await check('emptyLive: ничего не переключено', () => {
  const live = emptyLive()
  assert.deepEqual(live.guards, {})
  assert.deepEqual(live.models, {})
})

await check('readLive: отсутствие файла — не ошибка', () => {
  const live = readLive(join(tmp, 'нет.json'))
  assert.deepEqual(live.guards, {})
})

await check('readLive: битый файл возвращает пустое состояние', () => {
  const path = join(tempDir(), 'live.json')
  writeFileSync(path, 'не json', 'utf8')
  assert.deepEqual(readLive(path).guards, {})
})

await check('круговой обход: запись → чтение', () => {
  const path = liveFile(tempDir())
  writeLive(path, { guards: { gitPush: false }, models: { localFirst: true }, updated: '' })
  const read = readLive(path)
  assert.equal(read.guards.gitPush, false)
  assert.equal(read.models.localFirst, true)
  assert.ok(read.updated.length > 0, 'дата обновления должна проставиться')
})

await check('effectiveGuards: живое важнее конфигурации', () => {
  const cfg = cfgFor()
  assert.equal(effectiveGuards(cfg, emptyLive()).gitPush, true)
  assert.equal(effectiveGuards(cfg, { guards: { gitPush: false } }).gitPush, false)
})

await check('effectiveGuards: живое может включить выключенное в конфиге', () => {
  const cfg = cfgFor()
  assert.equal(effectiveGuards(cfg, emptyLive()).migrateAlpha, false)
  assert.equal(effectiveGuards(cfg, { guards: { migrateAlpha: true } }).migrateAlpha, true)
})

await check('effectiveGuards: покрывает все живые ключи', () => {
  const result = effectiveGuards(cfgFor(), emptyLive())
  for (const key of LIVE_GUARDS) assert.equal(typeof result[key], 'boolean', key)
})

await check('toggleGuard: известный ключ переключается', () => {
  const result = toggleGuard(emptyLive(), 'gitPush', false)
  assert.equal(result.ok, true)
  assert.equal(result.live.guards.gitPush, false)
})

await check('toggleGuard: неизвестный ключ отклоняется', () => {
  const result = toggleGuard(emptyLive(), 'нетТакого', true)
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('неизвестное правило'))
})

await check('toggleGuard: нечисловое значение отклоняется', () => {
  const result = toggleGuard(emptyLive(), 'gitPush', 'да')
  assert.equal(result.ok, false)
})

await check('toggleGuard: исходное состояние не меняется при отказе', () => {
  const live = emptyLive()
  toggleGuard(live, 'нетТакого', true)
  assert.deepEqual(live.guards, {})
})

await check('у каждого правила есть название и объяснение', () => {
  for (const key of LIVE_GUARDS) {
    assert.ok(GUARD_TITLES[key], `нет описания для ${key}`)
    assert.ok(GUARD_TITLES[key].title.length > 0)
    assert.ok(GUARD_TITLES[key].what.length > 10, key)
  }
})

await check('effectiveLocalFirst: живое важнее конфигурации', () => {
  const cfg = cfgFor()
  assert.equal(effectiveLocalFirst(cfg, emptyLive()), true)
  assert.equal(effectiveLocalFirst(cfg, { models: { localFirst: false } }), false)
})

await check('toggleLocalFirst: переключает и отклоняет мусор', () => {
  assert.equal(toggleLocalFirst(emptyLive(), false).live.models.localFirst, false)
  assert.equal(toggleLocalFirst(emptyLive(), 'нет').ok, false)
})

// ── тумблер действительно меняет поведение guards ────────────────────────────

await check('guards: выключенный флаг не срабатывает', () => {
  const cfg = cfgFor()
  const guards = buildGuards(cfg, (key) => effectiveGuards(cfg, emptyLive())[key])
  const exec = { name: 'pwsh', arguments: { command: 'git push origin master' } }
  const reason = guards.map((guard) => guard(exec)).find((item) => item !== undefined)
  assert.ok(reason !== undefined, 'при включённом флаге guard должен сработать')
})

await check('guards: тумблер меняет поведение без пересборки', () => {
  const cfg = cfgFor()
  let live = emptyLive()
  const guards = buildGuards(cfg, (key) => effectiveGuards(cfg, live)[key])
  const exec = { name: 'pwsh', arguments: { command: 'git push origin master' } }

  const before = guards.map((guard) => guard(exec)).find((item) => item !== undefined)
  assert.ok(before !== undefined, 'до переключения запрет действует')

  live = toggleGuard(live, 'gitPush', false).live
  const after = guards.map((guard) => guard(exec)).find((item) => item !== undefined)
  assert.equal(after, undefined, 'после выключения запрет не действует')
})

await check('guards: выключенный флаг можно включить обратно', () => {
  const cfg = cfgFor()
  let live = { guards: { gitPush: false } }
  const guards = buildGuards(cfg, (key) => effectiveGuards(cfg, live)[key])
  const exec = { name: 'pwsh', arguments: { command: 'git push origin master' } }

  assert.equal(guards.map((g) => g(exec)).find((r) => r !== undefined), undefined)
  live = toggleGuard(live, 'gitPush', true).live
  assert.ok(guards.map((g) => g(exec)).find((r) => r !== undefined) !== undefined)
})

await check('guards: без isOn поведение берётся из конфигурации', () => {
  const cfg = cfgFor()
  const guards = buildGuards(cfg)
  const exec = { name: 'pwsh', arguments: { command: 'git push origin master' } }
  assert.ok(guards.map((g) => g(exec)).find((r) => r !== undefined) !== undefined)
})

// ── учёт частоты ─────────────────────────────────────────────────────────────

await check('markUsage: считает по дням и в сумме', () => {
  const usage = markUsage(emptyUsage(), 'tools', 'read', '2026-12-12')
  const after = markUsage(usage, 'tools', 'read', '2026-12-12')
  assert.equal(after.tools.read.total, 2)
  assert.equal(after.tools.read.days['2026-12-12'], 2)
})

await check('markUsage: разные дни копятся отдельно', () => {
  let usage = markUsage(emptyUsage(), 'tools', 'read', '2026-12-11')
  usage = markUsage(usage, 'tools', 'read', '2026-12-12')
  assert.equal(usage.tools.read.days['2026-12-11'], 1)
  assert.equal(usage.tools.read.days['2026-12-12'], 1)
})

await check('markUsage: скиллы считаются отдельно от инструментов', () => {
  const usage = markUsage(emptyUsage(), 'skills', 'init', '2026-12-12')
  assert.equal(usage.skills.init.total, 1)
  assert.equal(usage.tools.init, undefined)
})

await check('markUsage: мусор игнорируется', () => {
  const usage = emptyUsage()
  assert.deepEqual(markUsage(usage, 'нет', 'x'), usage)
  assert.deepEqual(markUsage(usage, 'tools', ''), usage)
})

await check('countInWindow: считает только окно', () => {
  const now = new Date('2026-12-12T00:00:00Z')
  const entry = { total: 10, days: { '2026-12-12': 3, '2026-11-01': 7 } }
  assert.equal(countInWindow(entry, 30, now), 3)
  assert.equal(countInWindow(entry, 365, now), 10)
})

await check('countInWindow: пустая запись даёт ноль', () => {
  assert.equal(countInWindow(null, 30), 0)
  assert.equal(countInWindow(undefined, 30), 0)
  assert.equal(countInWindow({}, 30), 0)
})

await check('usageReport: сортирует по частоте', () => {
  let usage = emptyUsage()
  for (let i = 0; i < 5; i += 1) usage = markUsage(usage, 'tools', 'read')
  usage = markUsage(usage, 'tools', 'grep')
  const rows = usageReport(usage, {
    read: { kind: 'tools' },
    grep: { kind: 'tools' },
    write: { kind: 'tools' },
  })
  assert.equal(rows[0].name, 'read')
  assert.equal(rows[1].name, 'grep')
  assert.equal(rows[2].name, 'write')
})

await check('usageReport: называет неиспользованные', () => {
  const rows = usageReport(emptyUsage(), { read: { kind: 'tools' }, write: { kind: 'tools' } })
  assert.ok(rows.every((row) => row.window === 0))
})

await check('счётчик: пишет на диск при сбросе', () => {
  const path = usageFile(tempDir())
  const counter = makeCounter(path, { flushMs: 50 })
  counter.mark('tools', 'read')
  counter.flush()
  assert.equal(readUsage(path).tools.read.total, 1)
  counter.dispose()
})

await check('счётчик: dispose не теряет последние записи', () => {
  const path = usageFile(tempDir())
  const counter = makeCounter(path, { flushMs: 60000 })
  counter.mark('tools', 'grep')
  counter.dispose()
  assert.equal(readUsage(path).tools.grep.total, 1)
})

await check('счётчик: без записей файл не появляется', () => {
  const path = usageFile(tempDir())
  const counter = makeCounter(path, { flushMs: 60000 })
  counter.flush()
  counter.dispose()
  assert.deepEqual(readUsage(path).tools, {})
})

// ── вкладки ──────────────────────────────────────────────────────────────────

await check('четыре вкладки объявлены с названиями', () => {
  assert.deepEqual(TABS, ['overview', 'capabilities', 'rules', 'models'])
  for (const key of TABS) assert.ok(TAB_TITLES[key], key)
})

await check('overviewTab: читает спринт, решения, блокеры', () => {
  const dir = makeProject()
  const data = overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.equal(data.sprint.tasks, 2)
  assert.equal(data.sprint.done, 1)
  assert.equal(data.pending.length, 1)
  assert.equal(data.pending[0].id, 'В-01')
  assert.equal(data.blockers.length, 1)
  assert.equal(data.blockers[0].id, 'B-01')
  assert.equal(data.stage, 'пре-продакшен')
})

await check('overviewTab: считает расхождения', () => {
  const dir = makeProject()
  const data = overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.ok(data.drift !== null)
  assert.equal(typeof data.drift.errors, 'number')
  assert.ok(Array.isArray(data.drift.findings))
})

await check('overviewTab: неизвестный каталог — не «нет плана»', () => {
  // Пустой каталог означает «не знаю, где искать», а не «файла нет».
  // На живом проекте первое сообщение выглядело бы как поломка проекта.
  const data = overviewTab({ cwd: '', cfg: cfgFor() })
  assert.equal(data.cwdKnown, false)
  assert.ok(data.problems[0].includes('каталог сессии не определён'))
  assert.equal(data.sprint, null)
})

await check('overviewTab: известный каталог помечен', () => {
  const dir = makeProject()
  const data = overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.equal(data.cwdKnown, true)
})

await check('overviewTab: несколько открытых проектов названы', () => {
  // Найдено на живой машине: две сессии с разными каталогами, страница
  // показывала чужой проект и писала «нет файла плана» — на проекте, где
  // план есть. Человек решил бы, что сломан плагин.
  const dir = makeProject()
  const other = tempDir()
  const data = overviewTab({
    cwd: dir,
    cfg: cfgFor(),
    sessionCwds: () => [dir, other],
  })
  assert.ok(
    data.problems.some((line) => line.includes('открыто несколько проектов')),
    data.problems.join(' | '),
  )
  assert.ok(
    data.problems.some((line) => line.includes(other)),
    'другой каталог должен быть назван',
  )
})

await check('overviewTab: один проект — без лишнего предупреждения', () => {
  const dir = makeProject()
  const data = overviewTab({
    cwd: dir,
    cfg: cfgFor(),
    sessionCwds: () => [dir],
  })
  assert.ok(!data.problems.some((line) => line.includes('несколько проектов')))
})

await check('overviewTab: без sessionCwds не падает', () => {
  // Поле необязательное: страница может быть вызвана без списка сессий.
  const dir = makeProject()
  const data = overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.equal(data.cwdKnown, true)
  assert.ok(!data.problems.some((line) => line.includes('несколько проектов')))
})

await check('overviewTab: отсутствие плана объясняется', () => {
  const data = overviewTab({ cwd: tempDir(), cfg: cfgFor() })
  assert.equal(data.sprint, null)
  assert.ok(data.problems.length > 0)
})

await check('rulesTab: показывает все правила с флагами', () => {
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), [])
  assert.equal(data.guards.length, LIVE_GUARDS.length)
  const gitPush = data.guards.find((row) => row.key === 'gitPush')
  assert.equal(gitPush.enabled, true)
  const migrate = data.guards.find((row) => row.key === 'migrateAlpha')
  assert.equal(migrate.enabled, false)
})

await check('rulesTab: живой флаг отражается на вкладке', () => {
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, { guards: { gitPush: false } }, [])
  assert.equal(data.guards.find((row) => row.key === 'gitPush').enabled, false)
})

await check('rulesTab: журнал отказов показывается свежим сверху', () => {
  const journal = [
    { at: '2026-12-11', tool: 'pwsh', reason: 'старый' },
    { at: '2026-12-12', tool: 'edit', reason: 'новый' },
  ]
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), journal)
  assert.equal(data.denials[0].reason, 'новый')
})

await check('rulesTab: называет то, что требует перезагрузки', () => {
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), [])
  assert.ok(Object.keys(data.restartRequired).length >= 4)
  assert.ok(data.restartRequired.prompt.includes('активации'))
})

await check('modelsTab: три роли с моделями', () => {
  const data = modelsTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), {
    up: false,
    model: '',
    context: 0,
    error: 'не проверялся',
  })
  assert.equal(data.roles.length, 3)
  assert.equal(data.roles[0].model, 'plusvibe/deepseek')
  assert.equal(data.roles[1].local, true)
  assert.equal(data.roles[2].sameAsExecutor, true)
})

await check('modelsTab: localFirst отражает живой флаг', () => {
  const data = modelsTab({ cwd: tempDir(), cfg: cfgFor() }, { models: { localFirst: false } }, {})
  assert.equal(data.localFirst, false)
})

await check('capabilitiesTab: пустой учёт не врёт про использование', () => {
  const data = capabilitiesTab({ cwd: tempDir(), cfg: cfgFor(), usagePath: usageFile(tempDir()) }, {
    tools: { read: { kind: 'tools' } },
    skills: {},
  })
  assert.equal(data.tools.length, 1)
  assert.equal(data.tools[0].window, 0)
  assert.deepEqual(data.unused, ['read'])
})

await check('capabilitiesTab: использованное не попадает в неиспользованные', () => {
  const dir = tempDir()
  const path = usageFile(dir)
  const usage = markUsage(emptyUsage(), 'tools', 'read')
  writeFileSync(path, JSON.stringify(usage), 'utf8')
  const data = capabilitiesTab({ cwd: dir, cfg: cfgFor(), usagePath: path }, {
    tools: { read: { kind: 'tools' } },
    skills: {},
  })
  assert.equal(data.tools[0].window, 1)
  assert.deepEqual(data.unused, [])
})

await check('snapshot: отдаёт все четыре вкладки', async () => {
  const dir = makeProject()
  const data = await snapshot(
    { cwd: dir, cfg: cfgFor() },
    { live: emptyLive(), known: { tools: {}, skills: {}, plugins: [] }, journal: [], server: {} },
  )
  assert.equal(data.tabs.length, 4)
  for (const key of TABS) assert.ok(data[key] !== undefined, key)
  assert.ok(typeof data.updated === 'string')
})

await check('modelsTab: показывает состав агента', () => {
  const presets = [
    { id: 'standard', name: 'Standard', description: '', order: 1, broken: '' },
    { id: 'gds', name: 'GDS', description: 'Рабочая среда проекта', order: 5, broken: '' },
  ]
  const data = modelsTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), {}, presets)
  assert.equal(data.presets.length, 2)
  assert.equal(data.presets[1].id, 'gds')
})

await check('modelsTab: сломанный пресет виден с причиной', () => {
  // Сломанный пресет молча даёт сессию без инструментов: отметки мало,
  // нужна причина.
  const presets = [{ id: 'gds', name: 'GDS', description: '', order: 5, broken: 'нет пакета tool-pwsh' }]
  const data = modelsTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), {}, presets)
  assert.equal(data.presets[0].broken, 'нет пакета tool-pwsh')
})

await check('modelsTab: без списка пресетов вкладка не падает', () => {
  const data = modelsTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), {})
  assert.deepEqual(data.presets, [])
})

await check('snapshot: пресеты передаются на вкладку «Модели»', async () => {
  const dir = makeProject()
  const data = await snapshot(
    { cwd: dir, cfg: cfgFor() },
    {
      live: emptyLive(),
      known: { tools: {}, skills: {}, plugins: [] },
      journal: [],
      server: {},
      presets: [{ id: 'gds', name: 'GDS', description: '', order: 5, broken: '' }],
    },
  )
  assert.equal(data.models.presets.length, 1)
})

await check('snapshot: страница передаёт пресеты с сервера', () => {
  const text = readFileSync(join(ROOT, 'plugin', 'page.mjs'), 'utf8')
  assert.ok(text.includes('presets: options.presets'), 'пресеты должны попадать в снимок')
})

await check('index.mjs подключает реестр пресетов', () => {
  const text = readFileSync(join(ROOT, 'plugin', 'index.mjs'), 'utf8')
  assert.ok(text.includes("ctx.inject(['agentPresets']"), 'нужен сервис agentPresets')
  assert.ok(text.includes('agentPresets.list'), 'список берётся у реестра, а не из конфигурации')
  assert.ok(text.includes('broken'), 'сломанный пресет должен быть виден')
})

await check('overviewTab: показывает, чего не хватает в проекте', async () => {
  // Замена хука detect-gaps: список идёт на вкладку «Обзор».
  const dir = tempDir('gaps-tab')
  mkdirSync(join(dir, 'production'), { recursive: true })
  writeFileSync(join(dir, 'production/sprint.yaml'), 'epics: []\n', 'utf8')

  const data = await overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.ok(Array.isArray(data.gaps), 'поле gaps должно быть массивом')
  assert.ok(data.gaps.some((gap) => gap.file === 'STATE.md'), 'STATE.md нет — должен быть в пробелах')
})

await check('overviewTab: в полном проекте пробелов нет', async () => {
  const dir = makeProject()
  writeFileSync(join(dir, 'STATE.md'), '# Где мы\n', 'utf8')
  writeFileSync(join(dir, 'docs/PLAN.md'), '# План\n', 'utf8')
  writeFileSync(join(dir, 'docs/DECISIONS-PENDING.md'), '# Вопросы\n', 'utf8')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '# Индекс\n', 'utf8')

  const data = await overviewTab({ cwd: dir, cfg: cfgFor() })
  assert.deepEqual(data.gaps, [])
})

await check('capabilitiesPolicy: называет живое и требующее перезагрузки', () => {
  const policy = capabilitiesPolicy()
  assert.ok(policy.live.includes('gitPush'))
  assert.ok(policy.live.includes('localFirst'))
  assert.ok(policy.restartRequired.includes('prompt'))
  assert.ok(policy.restartRequired.includes('tools'))
})

// ── отложенные переключения ──────────────────────────────────────────────────

await check('togglePending: известный модуль запоминается', () => {
  const result = togglePending(emptyLive(), 'skills', false)
  assert.equal(result.ok, true)
  assert.equal(result.live.pending.skills, false)
})

await check('togglePending: неизвестный модуль отклоняется', () => {
  const result = togglePending(emptyLive(), 'нетТакого', true)
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('неизвестный модуль'))
})

await check('togglePending: нечисловое значение отклоняется', () => {
  assert.equal(togglePending(emptyLive(), 'skills', 'да').ok, false)
})

await check('applyPending: выключенное применяется при активации', () => {
  const cfg = cfgFor()
  assert.equal(cfg.skills.enabled, false)
  const withPending = applyPending(cfg, { pending: { skills: true } })
  assert.equal(withPending.skills.enabled, true)
})

await check('applyPending: конфигурация не мутируется', () => {
  const cfg = cfgFor()
  applyPending(cfg, { pending: { skills: true } })
  assert.equal(cfg.skills.enabled, false, 'исходный объект должен остаться прежним')
})

await check('applyPending: без отложенного ничего не меняется', () => {
  const cfg = cfgFor()
  const result = applyPending(cfg, emptyLive())
  assert.equal(result.skills.enabled, cfg.skills.enabled)
  assert.equal(result.prompt.enabled, cfg.prompt.enabled)
})

await check('applyPending: мусор в отложенном игнорируется', () => {
  const cfg = cfgFor()
  const result = applyPending(cfg, { pending: { skills: 'да', prompt: null } })
  assert.equal(result.skills.enabled, cfg.skills.enabled)
})

await check('pendingChanges: показывает только реальные расхождения', () => {
  const cfg = cfgFor()
  // skills выключены в конфигурации; просим включить — это расхождение.
  const rows = pendingChanges(cfg, { pending: { skills: true, tools: false } })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].scope, 'skills')
})

await check('pendingChanges: совпадающее с конфигурацией не показывается', () => {
  const cfg = cfgFor()
  const rows = pendingChanges(cfg, { pending: { skills: false } })
  assert.deepEqual(rows, [])
})

await check('маршрут: module:* пишет отложенное и говорит «не сразу»', async () => {
  const live = liveFile(tempDir())
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(
    new Request(`http://x${API_PREFIX}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ key: 'module:skills', value: true }),
    }),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.live, false, 'модуль не применяется мгновенно')
  assert.equal(readLive(live).pending.skills, true)
})

await check('маршрут: guard отвечает «применено сразу»', async () => {
  const live = liveFile(tempDir())
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(
    new Request(`http://x${API_PREFIX}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ key: 'gitPush', value: false }),
    }),
  )
  const body = await response.json()
  assert.equal(body.live, true, 'guard применяется мгновенно')
})

await check('capabilitiesTab: показывает модули с пометкой о перезагрузке', () => {
  const data = capabilitiesTab({ cwd: tempDir(), cfg: cfgFor(), usagePath: usageFile(tempDir()) }, {}, emptyLive())
  assert.ok(data.modules.length >= 5)
  for (const row of data.modules) {
    assert.ok(typeof row.enabled === 'boolean', row.scope)
    assert.ok(row.why.length > 0, `у ${row.scope} нет объяснения`)
  }
})

await check('rulesTab: показывает размер и предпросмотр ядра правил', () => {
  const text = '# Правила\n\nНе запускай Godot через shell.\n'
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), [], text)
  assert.equal(data.rules.chars, text.length)
  assert.ok(data.rules.approxTokens > 0)
  assert.ok(data.rules.preview.includes('Godot'))
})

await check('rulesTab: длинный текст обрезается в предпросмотре', () => {
  const text = 'я'.repeat(3000)
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), [], text)
  assert.equal(data.rules.chars, 3000)
  assert.ok(data.rules.preview.length < 1300, 'предпросмотр должен обрезаться')
  assert.ok(data.rules.preview.endsWith('…'))
})

await check('rulesTab: пустой текст не роняет вкладку', () => {
  const data = rulesTab({ cwd: tempDir(), cfg: cfgFor() }, emptyLive(), [], '')
  assert.equal(data.rules.chars, 0)
  assert.equal(data.rules.preview, '')
})

// ── маршрут ──────────────────────────────────────────────────────────────────

await check('маршрут: GET отдаёт снимок', async () => {
  const dir = makeProject()
  const live = liveFile(tempDir())
  const handler = makeHandler({
    cwd: () => dir,
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: ['godot_run'], skills: ['init'], plugins: [] }),
  })
  const response = await handler(new Request(`http://x${API_PREFIX}`, { method: 'GET' }))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.data.tabs.length, 4)
})

await check('маршрут: POST toggle меняет флаг и пишет файл', async () => {
  const dir = makeProject()
  const live = liveFile(tempDir())
  const handler = makeHandler({
    cwd: () => dir,
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(
    new Request(`http://x${API_PREFIX}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ key: 'gitPush', value: false }),
    }),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.guards.gitPush, false)
  assert.equal(readLive(live).guards.gitPush, false)
})

await check('маршрут: POST toggle с неизвестным ключом — 400', async () => {
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: liveFile(tempDir()),
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(
    new Request(`http://x${API_PREFIX}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ key: 'нет', value: true }),
    }),
  )
  assert.equal(response.status, 400)
})

await check('маршрут: битое тело не роняет обработчик', async () => {
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: liveFile(tempDir()),
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(
    new Request(`http://x${API_PREFIX}/toggle`, { method: 'POST', body: 'не json' }),
  )
  assert.equal(response.status, 400)
})

await check('маршрут: DELETE отклоняется', async () => {
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: liveFile(tempDir()),
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(new Request(`http://x${API_PREFIX}`, { method: 'DELETE' }))
  assert.equal(response.status, 405)
})

await check('маршрут: неизвестный путь — 404', async () => {
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: liveFile(tempDir()),
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(new Request(`http://x${API_PREFIX}/мусор`, { method: 'GET' }))
  assert.equal(response.status, 404)
})

await check('маршрут: reset возвращает конфигурацию', async () => {
  const live = liveFile(tempDir())
  writeLive(live, { guards: { gitPush: false }, models: {}, updated: '' })
  const handler = makeHandler({
    cwd: () => tempDir(),
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const response = await handler(new Request(`http://x${API_PREFIX}/reset`, { method: 'POST' }))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.guards.gitPush, true)
  assert.deepEqual(readLive(live).guards, {})
})

await check('readDenialJournal: нет файла — пусто', () => {
  assert.deepEqual(readDenialJournal(join(tmp, 'нет.json')), [])
})

await check('readDenialJournal: читает массив', () => {
  const path = join(tempDir(), 'journal.json')
  writeFileSync(path, JSON.stringify([{ reason: 'a' }, { reason: 'b' }]), 'utf8')
  assert.equal(readDenialJournal(path).length, 2)
})

await check('readDenialJournal: битый файл — пусто', () => {
  const path = join(tempDir(), 'journal.json')
  writeFileSync(path, 'не json', 'utf8')
  assert.deepEqual(readDenialJournal(path), [])
})

await check('маршрут: объект вместо функции конфигурации — ошибка при регистрации', () => {
  // Проверка на месте регистрации, а не на каждом запросе. Иначе ошибка
  // всплывает при открытии страницы и выглядит как «HTTP 400» без причины —
  // ровно это и случилось в первой версии.
  assert.throws(
    () => makeHandler({
      cwd: () => tempDir(),
      cfg: cfgFor(),
      livePath: liveFile(tempDir()),
      denialPath: join(tmp, 'нет.json'),
      registered: () => ({ tools: [], skills: [], plugins: [] }),
    }),
    /options\.cfg должен быть функцией/,
  )
})

await check('маршрут: объект вместо функции каталога — ошибка при регистрации', () => {
  assert.throws(
    () => makeHandler({
      cwd: tempDir(),
      cfg: cfgFor,
      livePath: liveFile(tempDir()),
      denialPath: join(tmp, 'нет.json'),
      registered: () => ({ tools: [], skills: [], plugins: [] }),
    }),
    /options\.cwd должен быть функцией/,
  )
})

await check('index.mjs передаёт конфигурацию функцией', () => {
  // Ошибка была именно в этом месте: page.mjs вызывал cfg как функцию,
  // а index.mjs передавал объект.
  const text = readFileSync(join(ROOT, 'plugin', 'index.mjs'), 'utf8')
  assert.ok(/cfg:\s*\(\)\s*=>\s*cfg/.test(text), 'нужно cfg: () => cfg')
  assert.ok(!/^\s*cfg,\s*$/m.test(text), 'объект cfg передавать нельзя')
})

await check('маршрут: регистрируется как handler, а не resource', () => {
  // Маршрут-ресурс отвечает только на GET и HEAD: POST на переключение
  // тумблера получал бы 405 ещё до обработчика.
  const text = readFileSync(join(ROOT, 'plugin', 'page.mjs'), 'utf8')
  assert.ok(/handler:\s*nodeHandler\(/.test(text), 'нужен handler')
  assert.ok(!/resource:\s*\(request\)\s*=>\s*handler\(request\)/.test(text), 'resource не пропускает POST')
})

await check('nodeHandler: POST доходит до обработчика', async () => {
  const dir = makeProject()
  const live = liveFile(tempDir())
  const handler = makeHandler({
    cwd: () => dir,
    cfg: cfgFor,
    livePath: live,
    denialPath: join(tmp, 'нет.json'),
    registered: () => ({ tools: [], skills: [], plugins: [] }),
  })
  const node = nodeHandler(handler)

  const chunks = [Buffer.from(JSON.stringify({ key: 'gitPush', value: false }), 'utf8')]
  const req = {
    method: 'POST',
    url: `${API_PREFIX}/toggle`,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }

  let status = 0
  let body = ''
  const res = {
    writeHead(code) {
      status = code
    },
    end(text) {
      body = text ?? ''
    },
  }

  await node(req, res)
  assert.equal(status, 200, `получен статус ${status}: ${body.slice(0, 120)}`)
  assert.equal(JSON.parse(body).ok, true)
  assert.equal(readLive(live).guards.gitPush, false)
})

await check('nodeHandler: сбой обработчика даёт 500 с причиной', async () => {
  const node = nodeHandler(async () => {
    throw new Error('нарочно')
  })
  let status = 0
  let body = ''
  const res = {
    writeHead(code) {
      status = code
    },
    end(text) {
      body = text ?? ''
    },
  }
  await node(
    { method: 'GET', url: API_PREFIX, headers: {}, async *[Symbol.asyncIterator]() {} },
    res,
  )
  assert.equal(status, 500)
  assert.ok(body.includes('нарочно'))
})

await check('describeRegistered: превращает списки в строки вкладки', () => {
  const known = describeRegistered({ tools: ['read'], skills: ['init'], plugins: [] })
  assert.equal(known.tools.read.kind, 'tools')
  assert.equal(known.skills.init.kind, 'skills')
})

// ── клиентская часть ─────────────────────────────────────────────────────────

await check('клиент: файл есть и объявлен в манифесте', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.files.includes('client.js'), 'client.js должен попадать в пакет')
  assert.ok(existsSync(join(ROOT, 'client.js')))
})

await check('клиент: регистрируется в загрузчике модулей', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes('__ModuleLoader__'), 'нет регистрации фабрики')
  assert.ok(text.includes("id: 'dsh-gds'"), 'id фабрики должен совпадать с именем пакета')
  assert.ok(text.includes('factory(require)'))
})

await check('клиент: не импортирует пакеты Harness', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  // Прямой импорт клиентских пакетов DSH ломается при их обновлении и
  // приводит к падению слота. React берётся из таблицы модулей браузера.
  assert.ok(!/require\(['"]@deepseek-ai\//.test(text), 'нельзя требовать пакеты DSH')
  assert.ok(!/from ['"]@deepseek-ai\//.test(text))
})

await check('клиент: React берётся из таблицы модулей', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes("require('react')"))
})

await check('клиент: четыре вкладки зарегистрированы', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  for (const key of ['overview', 'capabilities', 'rules', 'models']) {
    assert.ok(text.includes(`'${key}'`), `нет вкладки ${key}`)
  }
})

await check('клиент: регистрируется в settings.section', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes("ctx.slots.inject('settings.section'"))
  assert.ok(text.includes("name: 'settings.section'"))
})

await check('клиент: уборка через ctx.effect', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const effects = (text.match(/ctx\.effect\(/g) ?? []).length
  assert.ok(effects >= 2, `ctx.effect вызывается ${effects} раз, ожидалось не меньше двух`)
})

await check('клиент: цвета только из токенов темы', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  // Литеральные цвета сломали бы тёмную тему.
  const literals = text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
  assert.deepEqual(literals, [], `литеральные цвета: ${literals.join(', ')}`)
  assert.ok(text.includes('--dsw-alias-'))
})

await check('клиент: каждое имя токена существует в установленном DSH', () => {
  // Предыдущая версия теста проверяла лишь наличие подстроки `--dsw-alias-`,
  // и шесть выдуманных имён проходили её насквозь. Выдуманное имя молча
  // уходит в fallback, и оформление разваливается без единой ошибки.
  const known = themeTokens()
  if (known.size === 0) {
    // Пакет не найден (другая установка) — проверять не по чему, но и
    // делать вид, что проверено, нельзя.
    console.log('     (список токенов недоступен: проверка пропущена)')
    return
  }
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const used = [...new Set([...text.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]))]
  const unknown = used.filter((token) => !known.has(token))
  assert.deepEqual(unknown, [], `токенов нет в теме DSH: ${unknown.join(', ')}`)
})

await check('клиент: не пишет в document напрямую', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(!/document\.(body|createElement|querySelector)/.test(text))
})

await check('клиент: подписи есть на двух языках', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes('const RU = {'))
  assert.ok(text.includes('const en = {'))
  assert.ok(text.includes('ctx.locale.register'))
})

await check('клиент: словари ru и en совпадают по ключам', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const slice = (start) => {
    const from = text.indexOf(start)
    return text.slice(from, text.indexOf('\n    }', from))
  }
  const keys = (block) => [...block.matchAll(/^\s{6}(\w+):/gm)].map((m) => m[1])
  const ru = keys(slice('const RU = {'))
  const en = keys(slice('const en = {'))
  assert.ok(ru.length > 50, `ключей в RU: ${ru.length}`)
  assert.deepEqual(en.filter((key) => !ru.includes(key)), [], 'в en есть лишние ключи')
  assert.deepEqual(ru.filter((key) => !en.includes(key)), [], 'в en не хватает ключей')
})

await check('клиент: локаль читается через getSnapshot, а не current', () => {
  // `ctx.locale.current` не существует: у сервиса есть getSnapshot().active.
  // С несуществующим методом английский словарь был мёртвым кодом.
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  // Ищем вызов, а не упоминание в комментарии: в комментарии метод как раз
  // объясняется как несуществующий.
  assert.ok(!/ctx\.locale\.current\s*[?(]/.test(text), 'locale.current не существует')
  assert.ok(text.includes('getSnapshot'))
})

await check('клиент: страница не показывает «Загрузка…» вместо себя при обновлении', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  // После переключения тумблера нельзя сбрасывать весь экран: снимок
  // считает расхождения и ждёт /health, мигание длится секундами.
  assert.ok(text.includes('quiet'), 'нет тихого обновления')
  assert.ok(text.includes('refreshing'))
})

await check('клиент: ошибка переключения не проглатывается', () => {
  const code = readFileSync(join(ROOT, 'client.js'), 'utf8')
    // Комментарии не считаются: в них объясняется, почему так было нельзя.
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
  assert.ok(!/catch\(\(\) => load\(\)\)/.test(code), 'ошибка должна попадать в уведомление')
  assert.ok(code.includes('toggleFailed'))
})

await check('клиент: вкладки доступны с клавиатуры', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(/['"]tabpanel['"]/.test(text), 'нет role=tabpanel')
  assert.ok(text.includes('aria-controls'))
  assert.ok(text.includes('ArrowRight'))
  assert.ok(text.includes('ArrowLeft'))
  assert.ok(text.includes('tabIndex'))
})

await check('клиент: у раздела есть иконка', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes("'settings.section.icon'"), 'без иконки раздел неотличим от служебных')
})

await check('клиент: склонение по числу, а не «1 ошибок»', () => {
  const text = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.ok(text.includes('function plural('), 'нет функции склонения')
  assert.ok(text.includes('errorsForms'), 'нет форм для ошибок')
  assert.ok(text.includes('warningsForms'), 'нет форм для предупреждений')
  // Числа не должны подставляться напрямую рядом с существительным.
  assert.ok(!/\$\{drift\.errors\} \$\{t\.errors\}/.test(text))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
