/**
 * Тесты закрытия сессии и выкладки: `/session-close` и `/deploy`.
 *
 * Зачем отдельный набор: это команды, которые **меняют файлы проекта** —
 * `STATE.md`, чекпоинт, журнал. Ошибка здесь тихая: команда отчитается
 * «успешно», а состояние останется старым, и следующая сессия начнёт с
 * неверной картины. Поэтому проверяется не «команда не упала», а «что именно
 * она записала».
 *
 * Запуск: node tests/lifecycle.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { powershellScript, registerCommands } from '../plugin/commands.mjs'
import { normalizeConfig } from '../plugin/config.mjs'
import { buildState, readStateNote } from '../plugin/memory.mjs'

process.env.DSH_ERA_LOG = 'off'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let failures = 0
let passed = 0
let skipped = 0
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

/**
 * Проверка, которая имеет смысл только на Windows.
 *
 * `/deploy` запускает `.ps1` через `powershell.exe` — на Linux и macOS его
 * нет. Пропуск печатается явно: молчаливое «тестов стало меньше» выглядит
 * как зелёный прогон, хотя часть работы не проверена.
 */
async function checkWindows(label, run) {
  if (process.platform !== 'win32') {
    skipped += 1
    console.log(`skip ${label} (только Windows: нужен powershell.exe)`)
    return
  }
  await check(label, run)
}

const dirs = []
function tempDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `era-life-${label}-`))
  dirs.push(dir)
  return dir
}

function cleanup() {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}

/** Поддельный сервис команд: собирает зарегистрированные определения. */
function makeScoped() {
  const registered = []
  return {
    commands: {
      register: (definition) => {
        registered.push(definition)
        return () => {}
      },
    },
    registered,
  }
}

function invocationAt(cwd, rawInput = '') {
  return {
    commandId: 'test',
    agent: { session: { header: { cwd } } },
    rawInput,
    attachments: [],
    signal: undefined,
  }
}

const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

/** Конфигурация с выключенным сервером: сеть в тестах не трогаем. */
function cfgWith(overrides = {}) {
  return normalizeConfig({
    commands: { enabled: true },
    models: { localBaseUrl: '', serverScript: '', ...(overrides.models ?? {}) },
    ...overrides,
  })
}

/** Проект с планом работ, чтобы `STATE.md` было из чего собирать. */
function makeProject(label) {
  const dir = tempDir(label)
  mkdirSync(join(dir, 'production'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  mkdirSync(join(dir, 'design/gdd/systems'), { recursive: true })
  writeFileSync(
    join(dir, 'production/sprint.yaml'),
    [
      'project: Тест',
      'epics:',
      '  - id: E-1',
      '    title: Эпик',
      '    plan: PL-01',
      '    stories:',
      '      - id: S-1',
      '        title: Сторис',
      '        tasks:',
      '          - id: T-1',
      '            title: Сделано',
      '            status: done',
      '          - id: T-2',
      '            title: Следующее',
      '            status: todo',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(dir, 'docs/PLAN.md'),
    ['# План', '', '## PL-01 — Крупная задача', '', '**Статус:** active', ''].join('\n'),
    'utf8',
  )
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '# Индекс\n', 'utf8')
  return dir
}

/** Обработчик команды по имени. */
function handlerFor(name, cfg = cfgWith()) {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const found = scoped.registered.find((command) => command.name === name)
  assert.ok(found !== undefined, `команда ${name} не зарегистрирована`)
  return found
}

// ── ручной раздел STATE.md ───────────────────────────────────────────────────

check('readStateNote: достаёт текст ручного раздела', () => {
  const text = [
    '# Где мы сейчас',
    '',
    '## Этап',
    '',
    'продакшен',
    '',
    '## Что в работе',
    '',
    'Доделываю выкладку и проверяю логи.',
    '',
    '## Что сделано',
    '',
    '- что-то',
    '',
  ].join('\n')
  assert.equal(readStateNote(text), 'Доделываю выкладку и проверяю логи.')
})

check('readStateNote: многострочный раздел сохраняется целиком', () => {
  const text = '## Что в работе\n\nстрока один\nстрока два\n\n## Дальше\n\nпрочее\n'
  assert.equal(readStateNote(text), 'строка один\nстрока два')
})

check('readStateNote: заглушка — не ручной текст', () => {
  assert.equal(readStateNote('## Что в работе\n\n_не указано_\n\n## Дальше\n'), '')
})

check('readStateNote: пустой файл и отсутствие раздела дают пусто', () => {
  assert.equal(readStateNote(''), '')
  assert.equal(readStateNote('## Этап\n\nпродакшен\n'), '')
})

check('buildState: ручной текст попадает в раздел «Что в работе»', () => {
  const text = buildState({
    plan: { items: [] },
    sprint: { epics: [] },
    pending: { awaiting: [] },
    journals: [],
    note: 'моя заметка',
  })
  assert.ok(text.includes('моя заметка'))
})

// ── /session-close ──────────────────────────────────────────────────────────

await check('/session-close: пересобирает STATE.md, а не только сообщает о нём', async () => {
  const dir = makeProject('close-state')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy'),
    agent: invocationAt(dir).agent,
  })
  assert.equal(result.kind, 'success', result.text)
  assert.ok(existsSync(join(dir, 'STATE.md')), 'STATE.md должен появиться')
  const state = readFileSync(join(dir, 'STATE.md'), 'utf8')
  assert.ok(state.includes('Следующее'), 'в STATE.md должна быть следующая задача')
  assert.ok(result.text.includes('пересобран'), result.text)
})

await check('/session-close: ручной раздел переживает пересборку', async () => {
  // Главная ловушка: пересборка стирает то, что человек написал руками.
  const dir = makeProject('close-note')
  writeFileSync(
    join(dir, 'STATE.md'),
    '# Где мы сейчас\n\n## Что в работе\n\nДержу выкладку под контролем.\n\n## Что сделано\n\n- старое\n',
    'utf8',
  )
  const close = handlerFor('session-close')
  await close.handler({ ...invocationAt(dir, '--no-commit --no-deploy'), agent: invocationAt(dir).agent })

  const state = readFileSync(join(dir, 'STATE.md'), 'utf8')
  assert.ok(state.includes('Держу выкладку под контролем.'), 'ручной текст потерян')
})

await check('/session-close: пишет чекпоинт во время сессии', async () => {
  const dir = makeProject('close-checkpoint')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy'),
    agent: invocationAt(dir).agent,
  })
  const path = join(dir, 'production/session-state/active.md')
  assert.ok(existsSync(path), 'чекпоинт должен быть записан')
  const text = readFileSync(path, 'utf8')
  assert.ok(text.startsWith('# Чекпоинт сессии'), text.slice(0, 60))
  assert.ok(text.includes('Спринт:'), 'в чекпоинте должна быть сводка спринта')
  assert.ok(result.text.includes('Чекпоинт'), result.text)
})

await check('/session-close: дописывает журнал с заголовком', async () => {
  const dir = makeProject('close-journal')
  const close = handlerFor('session-close')
  await close.handler({ ...invocationAt(dir, '--no-commit --no-deploy'), agent: invocationAt(dir).agent })

  const journal = join(dir, '.agents/journal/session.md')
  assert.ok(existsSync(journal), 'журнал сессии должен появиться')
  const text = readFileSync(journal, 'utf8')
  assert.ok(text.includes('## '), 'запись журнала должна иметь заголовок второго уровня')
  assert.ok(text.includes('сессия закрыта'))
})

await check('/session-close: проверяет расхождения', async () => {
  const dir = makeProject('close-drift')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('Расхождения'), result.text)
})

await check('/session-close: не запускает выкладку, когда --no-deploy', async () => {
  const dir = makeProject('close-nodeploy')
  mkdirSync(join(dir, 'infra'), { recursive: true })
  // Скрипт, который оставил бы след. Он не должен запуститься.
  writeFileSync(join(dir, 'infra/sync-server.ps1'), 'New-Item -Path "was-run.txt" -ItemType File\n', 'utf8')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('Выкладка: пропущена'), result.text)
  assert.equal(existsSync(join(dir, 'was-run.txt')), false, 'скрипт выкладки не должен запускаться')
})

await check('/session-close: --no-check пропускает расхождения', async () => {
  const dir = makeProject('close-nocheck')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy --no-check'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('проверка пропущена'), result.text)
})

await check('/session-close: без плана работ называет причину, а не молчит', async () => {
  const dir = tempDir('close-noplan')
  const close = handlerFor('session-close')
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy --no-check'),
    agent: invocationAt(dir).agent,
  })
  assert.equal(result.kind, 'success', 'команда не должна падать')
  assert.ok(result.text.includes('не пересобрано') || result.text.includes('нет файла'), result.text)
})

await check('/session-close: не запускает сервер, если он не запущен', async () => {
  const dir = makeProject('close-server')
  const close = handlerFor('session-close', cfgWith({ models: { localBaseUrl: 'http://127.0.0.1:9' } }))
  const result = await close.handler({
    ...invocationAt(dir, '--no-commit --no-deploy --no-check'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('Сервер: не запущен'), result.text)
})

// ── /deploy ─────────────────────────────────────────────────────────────────

await check('/deploy: останавливает сервер перед сборкой', async () => {
  // stopBeforeBuild по умолчанию включён; сервер на недоступном порту —
  // значит «не запущен», и команда должна это назвать, а не молчать.
  const dir = makeProject('deploy-stop')
  const deploy = handlerFor(
    'deploy',
    cfgWith({ models: { localBaseUrl: 'http://127.0.0.1:9', stopBeforeBuild: true } }),
  )
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-build --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.equal(result.kind, 'success', result.text)
  assert.ok(result.text.includes('Сервер:'), result.text)
  assert.ok(result.text.includes('останавливать нечего'), result.text)
})

await check('/deploy: называет выключенную остановку, а не делает вид', async () => {
  const dir = makeProject('deploy-nostop')
  const deploy = handlerFor('deploy', cfgWith({ models: { localBaseUrl: '', stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-build --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('остановка перед сборкой выключена'), result.text)
})

await checkWindows('/deploy: находит скрипт сборки проекта', async () => {
  const dir = makeProject('deploy-build')
  mkdirSync(join(dir, 'tools'), { recursive: true })
  // Скрипт печатает строку и выходит: проверяем факт вызова, а не сборку.
  // BOM обязателен: PowerShell 5.1 читает .ps1 без BOM как ANSI и ломает
  // русский текст ещё на входе. Так же написаны настоящие скрипты проекта.
  writeFileSync(
    join(dir, 'tools/build-platforms.ps1'),
    '\uFEFFWrite-Output "сборка прошла"\nexit 0\n',
    'utf8',
  )

  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('tools/build-platforms.ps1'), result.text)
  assert.ok(result.text.includes('Сборка: готово'), result.text)
})

await checkWindows('/deploy: русский вывод скрипта читается, а не превращается в мусор', async () => {
  // Найдено на живом прогоне: PowerShell 5.1 пишет в cp866, Node читает как
  // UTF-8 — и в отчёте вместо «сборка прошла» появлялись вопросительные знаки.
  const dir = makeProject('deploy-encoding')
  mkdirSync(join(dir, 'tools'), { recursive: true })
  writeFileSync(
    join(dir, 'tools/build-platforms.ps1'),
    '\uFEFFWrite-Output "готово к выкладке"\nexit 0\n',
    'utf8',
  )
  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('готово к выкладке'), `вывод испорчен: ${result.text}`)
  assert.ok(!/\uFFFD/.test(result.text), 'в выводе есть символы замены — кодировка сломана')
})

await check('/deploy: без скрипта сборки не выдумывает пресеты', async () => {
  const dir = makeProject('deploy-nobuild')
  writeFileSync(join(dir, 'export_presets.cfg'), '[preset.0]\nname="Windows"\n', 'utf8')

  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('export_presets.cfg'), result.text)
  assert.ok(result.text.includes('godot_export'), 'должен предложить ручную сборку')
})

await check('/deploy: --no-build и --no-sync пропускают шаги', async () => {
  const dir = makeProject('deploy-flags')
  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-build --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('Сборка: пропущена'), result.text)
  assert.ok(result.text.includes('Выкладка: пропущена'), result.text)
})

await check('/deploy: не запускает выкладку, если она запрещена флагом', async () => {
  const dir = makeProject('deploy-notsync')
  mkdirSync(join(dir, 'infra'), { recursive: true })
  writeFileSync(join(dir, 'infra/sync-server.ps1'), 'New-Item -Path "was-run.txt" -ItemType File\n', 'utf8')
  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-build --no-sync'),
    agent: invocationAt(dir).agent,
  })
  assert.equal(existsSync(join(dir, 'was-run.txt')), false, 'скрипт выкладки не должен запускаться')
})

await check('/deploy: нет скрипта выкладки — называет это, а не молчит', async () => {
  const dir = makeProject('deploy-nosync')
  const deploy = handlerFor('deploy', cfgWith({ models: { stopBeforeBuild: false } }))
  const result = await deploy.handler({
    ...invocationAt(dir, '--no-bump --no-build'),
    agent: invocationAt(dir).agent,
  })
  assert.ok(result.text.includes('infra/sync-server.ps1'), result.text)
  assert.ok(result.text.includes('шаг пропущен'), result.text)
})

// ── вызов PowerShell ────────────────────────────────────────────────────────

check('powershellScript: выставляет кодировку вывода', () => {
  const argv = powershellScript('C:\\проект\\tools\\build.ps1')
  assert.equal(argv[0], 'powershell')
  assert.ok(argv.includes('-Command'), 'нужен -Command, а не -File: кодировку негде выставить')
  assert.ok(!argv.includes('-File'), 'с -File кодировку выставить нечем')
  assert.ok(argv.some((part) => part.includes('OutputEncoding')), 'кодировка не выставляется')
  assert.ok(argv.some((part) => part.includes('UTF8')))
})

check('powershellScript: путь экранируется одинарными кавычками', () => {
  // Путь с пробелом — обычное дело на Windows; без кавычек он развалится
  // на два аргумента.
  const argv = powershellScript('C:\\Мои проекты\\build.ps1')
  const command = argv[argv.length - 1]
  assert.ok(command.includes("'C:\\Мои проекты\\build.ps1'"), command)
})

check('powershellScript: одинарная кавычка в пути удваивается', () => {
  // Правило PowerShell для строк в одинарных кавычках: `'` внутри → `''`.
  const argv = powershellScript("C:\\it's\\build.ps1")
  const command = argv[argv.length - 1]
  assert.ok(command.includes("'C:\\it''s\\build.ps1'"), command)
})

check('powershellScript: код возврата скрипта доходит до нас', () => {
  const argv = powershellScript('C:\\b.ps1')
  const command = argv[argv.length - 1]
  assert.ok(command.includes('$LASTEXITCODE'), 'без этого ошибка скрипта выглядела бы успехом')
  assert.ok(command.includes('exit'), 'exit нужен, чтобы код вернулся')
})

// ── описания ────────────────────────────────────────────────────────────────

await check('/session-close и /deploy показывают свои флаги по --help', async () => {
  // Раньше флаги перечислялись в описании: строка разрасталась до 110
  // символов и читалась один раз. Теперь описание — одна мысль, а флаги
  // открываются по запросу. Проверяется, что они не потеряны.
  const close = handlerFor('session-close')
  const closeHelp = await close.handler({ rawInput: '--help', agent: null, attachments: [], signal: undefined })
  for (const flag of ['--no-commit', '--no-deploy', '--no-check']) {
    assert.ok(closeHelp.text.includes(flag), `в справке session-close нет ${flag}`)
  }

  const deploy = handlerFor('deploy')
  const deployHelp = await deploy.handler({ rawInput: '--help', agent: null, attachments: [], signal: undefined })
  for (const flag of ['--no-bump', '--no-build', '--no-sync']) {
    assert.ok(deployHelp.text.includes(flag), `в справке deploy нет ${flag}`)
  }
})

await check('описания session-close и deploy укладываются в строку меню', () => {
  for (const name of ['session-close', 'deploy']) {
    const command = handlerFor(name)
    assert.ok(command.description.length <= 70, `/${name}: ${command.description.length} символов`)
  }
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло, ${skipped} пропущено`)
  process.exitCode = 1
} else if (skipped > 0) {
  console.log(`\nвсе проверки прошли: ${passed} (пропущено ${skipped} — платформа)`)
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
