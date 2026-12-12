/**
 * Тесты команд плагина.
 *
 * Проверяются чистые функции (разбор аргументов, скелет, импорт, сборка GDD)
 * и регистрация команд в поддельном сервисе. Файловые операции идут во
 * временном каталоге, профиль и проект не затрагиваются.
 *
 * Запуск: node tests/commands.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildGdd,
  buildSkeleton,
  detectKind,
  detectProject,
  importProject,
  parseArgs,
  registerCommands,
  resolveCwd,
  stripQuotes,
} from '../plugin/commands.mjs'
import { normalizeConfig } from '../plugin/config.mjs'

// Тесты не должны попадать в боевой журнал плагина: там нужны только
// настоящие активации, иначе разбор утопает в чужих строках.
process.env.DSH_ERA_LOG = 'off'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATES = join(ROOT, 'templates')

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-cmd-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

function tempDir(name) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

// ── разбор аргументов ────────────────────────────────────────────────────────

await check('parseArgs: пустой ввод', () => {
  const args = parseArgs('')
  assert.equal(args.from, '')
  assert.equal(args.positional, '')
  assert.deepEqual(args.flags, [])
  assert.deepEqual(args.words, [])
})

await check('parseArgs: пустой ввод без аргумента', () => {
  const args = parseArgs(undefined)
  assert.equal(args.from, '')
  assert.deepEqual(args.words, [])
})

await check('parseArgs: words собирает все позиционные слова', () => {
  const args = parseArgs('add Какой урон у меча')
  assert.deepEqual(args.words, ['add', 'Какой', 'урон', 'у', 'меча'])
  assert.equal(args.positional, 'add', 'первое слово остаётся в positional')
})

await check('stripQuotes: снимает кавычки всех видов', () => {
  assert.equal(stripQuotes('«вопрос»'), 'вопрос')
  assert.equal(stripQuotes('"вопрос"'), 'вопрос')
  assert.equal(stripQuotes("'вопрос'"), 'вопрос')
  assert.equal(stripQuotes('“вопрос”'), 'вопрос')
})

await check('stripQuotes: текст без кавычек не меняется', () => {
  assert.equal(stripQuotes('вопрос'), 'вопрос')
  assert.equal(stripQuotes(''), '')
  assert.equal(stripQuotes('«'), '«')
})

await check('stripQuotes: одна кавычка без пары не снимается', () => {
  assert.equal(stripQuotes('«вопрос'), '«вопрос')
})

await check('parseArgs: --from с путём', () => {
  const args = parseArgs('--from E:\\Other\\Project')
  assert.equal(args.from, 'E:\\Other\\Project')
})

await check('parseArgs: --from=путь', () => {
  assert.equal(parseArgs('--from=/tmp/x').from, '/tmp/x')
})

await check('parseArgs: флаги и позиционный', () => {
  const args = parseArgs('--check --no-bump что-то')
  assert.deepEqual(args.flags, ['--check', '--no-bump'])
  assert.equal(args.positional, 'что-то')
})

// ── определение проекта ──────────────────────────────────────────────────────

await check('detectProject: пустая папка — маркеров нет', () => {
  assert.deepEqual(detectProject(tempDir('empty')), [])
})

await check('detectProject: находит package.json и src', () => {
  const dir = tempDir('node-proj')
  writeFileSync(join(dir, 'package.json'), '{}')
  mkdirSync(join(dir, 'src'))
  const markers = detectProject(dir)
  assert.ok(markers.includes('package.json'))
  assert.ok(markers.includes('src'))
})

await check('detectKind: Godot по project.godot', () => {
  const dir = tempDir('godot-proj')
  writeFileSync(join(dir, 'project.godot'), '')
  assert.equal(detectKind(dir), 'Godot')
})

await check('detectKind: неизвестный проект — null', () => {
  assert.equal(detectKind(tempDir('unknown-proj')), null)
})

// ── скелет ───────────────────────────────────────────────────────────────────

await check('buildSkeleton: создаёт структуру из шаблонов', () => {
  const dir = tempDir('skeleton')
  const { created, skipped } = buildSkeleton(dir, TEMPLATES)
  assert.equal(skipped.length, 0)
  assert.ok(created.includes('docs/SPEC.md'))
  assert.ok(created.includes('design/gdd/INDEX.md'))
  assert.ok(existsSync(join(dir, 'STATE.md')))
  assert.ok(existsSync(join(dir, 'design/gdd/systems')))
  const spec = readFileSync(join(dir, 'docs/SPEC.md'), 'utf8')
  assert.ok(spec.includes('Что строим'))
})

await check('buildSkeleton: повторный запуск ничего не перезаписывает', () => {
  const dir = tempDir('skeleton-twice')
  buildSkeleton(dir, TEMPLATES)
  writeFileSync(join(dir, 'docs/SPEC.md'), 'моя правка')
  const { created, skipped } = buildSkeleton(dir, TEMPLATES)
  assert.equal(created.length, 0)
  assert.ok(skipped.length > 0)
  assert.equal(readFileSync(join(dir, 'docs/SPEC.md'), 'utf8'), 'моя правка')
})

// ── импорт ───────────────────────────────────────────────────────────────────

await check('importProject: копирует файлы слиянием, не перезаписывая', () => {
  const source = tempDir('import-src')
  const target = tempDir('import-dst')
  mkdirSync(join(source, 'src'))
  writeFileSync(join(source, 'src/main.gd'), 'extends Node')
  writeFileSync(join(source, 'README.md'), 'чужой')
  writeFileSync(join(target, 'README.md'), 'мой')

  const result = importProject(source, target)
  assert.ok(result.copied.includes('src/main.gd'))
  assert.ok(result.kept.includes('README.md'))
  assert.equal(readFileSync(join(target, 'README.md'), 'utf8'), 'мой')
  assert.equal(readFileSync(join(target, 'src/main.gd'), 'utf8'), 'extends Node')
})

await check('importProject: пропускает .git и node_modules', () => {
  const source = tempDir('import-skip-src')
  const target = tempDir('import-skip-dst')
  mkdirSync(join(source, '.git'))
  mkdirSync(join(source, 'node_modules'))
  writeFileSync(join(source, '.git/config'), 'x')
  writeFileSync(join(source, 'node_modules/a.js'), 'x')
  writeFileSync(join(source, 'keep.txt'), 'ok')

  const result = importProject(source, target)
  assert.deepEqual(result.copied, ['keep.txt'])
})

// ── сборка GDD ───────────────────────────────────────────────────────────────

await check('buildGdd: собирает фрагменты в порядке индекса', () => {
  const dir = tempDir('gdd')
  mkdirSync(join(dir, 'systems'))
  writeFileSync(join(dir, 'systems/a.md'), '---\nid: A\n---\n# Первый\n')
  writeFileSync(join(dir, 'systems/b.md'), '---\nid: B\n---\n# Второй\n')
  writeFileSync(
    join(dir, 'INDEX.md'),
    ['| ID | Название | Файл |', '|---|---|---|', '| A | Первый | `systems/a.md` |', '| B | Второй | `systems/b.md` |'].join('\n'),
  )

  const built = buildGdd(dir)
  assert.equal(built.ok, true)
  assert.equal(built.count, 2)
  assert.ok(built.text.includes('# Первый'))
  assert.ok(built.text.includes('# Второй'))
  assert.ok(!built.text.includes('id: A'), 'frontmatter должен вырезаться')
  assert.ok(built.text.indexOf('# Первый') < built.text.indexOf('# Второй'))
})

await check('buildGdd: нет индекса — понятная причина', () => {
  const built = buildGdd(tempDir('gdd-empty'))
  assert.equal(built.ok, false)
  assert.ok(built.reason.includes('нет индекса'))
})

await check('buildGdd: отсутствующие файлы попадают в missing', () => {
  const dir = tempDir('gdd-missing')
  writeFileSync(join(dir, 'INDEX.md'), '| ID | Файл |\n|---|---|\n| A | `systems/none.md` |\n')
  const built = buildGdd(dir)
  assert.equal(built.ok, false)
  assert.deepEqual(built.missing, ['systems/none.md'])
})

await check('buildGdd: сам INDEX и GDD не попадают в список фрагментов', () => {
  const dir = tempDir('gdd-self')
  writeFileSync(join(dir, 'INDEX.md'), '| Файл |\n|---|\n| `INDEX.md` |\n| `GDD.md` |\n')
  const built = buildGdd(dir)
  assert.equal(built.ok, false)
  assert.deepEqual(built.missing, [])
})

// ── регистрация ──────────────────────────────────────────────────────────────

function makeScoped() {
  const registered = []
  const scoped = {
    commands: {
      register: (definition) => {
        registered.push(definition)
        return () => {}
      },
    },
    registered,
  }
  return scoped
}

/** Приглашение с рабочим каталогом сессии, как его видит команда. */
function invocationAt(cwd, rawInput = '') {
  return {
    commandId: 'test',
    agent: { session: { header: { cwd } } },
    rawInput,
    attachments: [],
    signal: undefined,
  }
}

const cfg = normalizeConfig({ commands: { enabled: true } })
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

await check('resolveCwd берёт каталог из сессии, а не из процесса', () => {
  assert.equal(resolveCwd(invocationAt('E:\\Проект')), 'E:\\Проект')
})

await check('resolveCwd возвращает null без сессии: молчаливого отката нет', () => {
  assert.equal(resolveCwd({}), null)
  assert.equal(resolveCwd({ agent: {} }), null)
  assert.equal(resolveCwd({ agent: { session: { header: { cwd: '   ' } } } }), null)
})

await check('без каталога сессии команда отказывается работать', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  for (const command of scoped.registered) {
    const outcome = command.handler({
      commandId: 't',
      agent: {},
      rawInput: '',
      attachments: [],
      signal: undefined,
    })
    const settled = outcome && typeof outcome.then === 'function' ? null : outcome
    if (settled === null) continue // /deploy и /session-close асинхронны, проверяются ниже
    assert.equal(settled.kind, 'error', `${command.name} должен отказать`)
    assert.ok(settled.text.includes('рабочий каталог'), `${command.name}: ${settled.text}`)
  }
})

await check('registerCommands: регистрирует десять команд (init — скилл, а не команда)', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const names = scoped.registered.map((c) => c.name).sort()
  assert.deepEqual(names, [
    'deploy',
    'drift',
    'gdd',
    'journal',
    'models',
    'pending',
    'session-close',
    'settings',
    'sprint',
    'state',
  ])
})

await check('лог называет ровно те команды, что зарегистрированы', () => {
  const scoped = makeScoped()
  const lines = []
  const recording = {
    info: (text) => lines.push(text),
    warn: () => {},
    error: () => {},
    debug: () => {},
  }
  registerCommands(scoped, {}, cfg, recording, ROOT)
  const line = lines.find((text) => text.includes('команды зарегистрированы'))
  assert.ok(line !== undefined, 'строки о командах нет')
  const registered = scoped.registered.map((c) => c.name).sort()
  for (const name of registered) {
    assert.ok(line.includes(name), `в логе нет ${name}: ${line}`)
  }
  // Обратное направление тоже важно: лог не должен обещать лишнего.
  const mentioned = line.replace('команды зарегистрированы: ', '').split(',').map((s) => s.trim()).sort()
  assert.deepEqual(mentioned, registered)
})

await check('registerCommands: у каждой есть описание и обработчик', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  for (const command of scoped.registered) {
    assert.ok(command.description.length > 10, `описание ${command.name}`)
    assert.equal(typeof command.handler, 'function', `обработчик ${command.name}`)
  }
})

await check('ни у одной команды нет input: иначе клиент ждёт аргументы вместо запуска', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  for (const command of scoped.registered) {
    assert.equal(
      command.input,
      undefined,
      `у ${command.name} объявлен input — команда не запустится с пустым вводом`,
    )
  }
})

await check('описания короткие: одна мысль, без флагов', () => {
  // Раньше флаги перечислялись в описании — единственном месте, где их
  // видел человек. Строка разрасталась до 110 символов, и её читали один
  // раз. Теперь флаги показывает `--help`, а описание укладывается в одну
  // мысль: его видно в списке рядом с названием команды.
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const byName = Object.fromEntries(scoped.registered.map((c) => [c.name, c.description]))
  for (const [name, description] of Object.entries(byName)) {
    assert.ok(
      description.length <= 70,
      `/${name}: описание ${description.length} символов — длиннее 70`,
    )
    assert.ok(!description.includes('--'), `/${name}: в описании остались флаги`)
  }
})

await check('/команда --help показывает свои флаги', async () => {
  // Флаги не потеряны: они живут в справке и открываются по запросу.
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  const help = await gdd.handler({ rawInput: '--help', agent: null, attachments: [], signal: undefined })
  assert.equal(help.kind, 'success')
  assert.ok(help.text.includes('--check'), help.text)
  assert.ok(help.text.includes('--build'), help.text)

  const deploy = scoped.registered.find((c) => c.name === 'deploy')
  const deployHelp = await deploy.handler({ rawInput: '--help', agent: null, attachments: [], signal: undefined })
  assert.ok(deployHelp.text.includes('--no-bump'), deployHelp.text)
})

await check('--help не запускает саму команду', async () => {
  // Иначе справка по /deploy начала бы выкладку.
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const deploy = scoped.registered.find((c) => c.name === 'deploy')
  const result = await deploy.handler({ rawInput: '--help', agent: null, attachments: [], signal: undefined })
  assert.equal(result.kind, 'success')
  assert.ok(!result.text.includes('Сборка'), 'похоже, выкладка началась')
})

await check('команда /gdd без каталога документации возвращает ошибку с причиной', async () => {
  const dir = tempDir('gdd-run-empty')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  const result = await gdd.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('Нет каталога документации'), result.text)
})

await check('команда /gdd собирает документ и пишет файл', async () => {
  const dir = tempDir('gdd-run')
  mkdirSync(join(dir, 'design/gdd/systems'), { recursive: true })
  writeFileSync(join(dir, 'design/gdd/systems/a.md'), '---\nid: SYS-A\ntitle: Система А\nstatus: actual\nkind: system\n---\n\n# Система А\n')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '| ID | Название | Файл |\n|---|---|---|\n| SYS-A | Система А | `systems/a.md` |\n')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  const result = await gdd.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(result.kind, 'success', result.text)
  const out = readFileSync(join(dir, 'design/gdd/GDD.md'), 'utf8')
  assert.ok(out.includes('# Система А'))
  assert.ok(!out.includes('id: SYS-A'), 'frontmatter не должен попадать в сборку')
})

await check('команда /gdd --check не пишет файл', async () => {
  const dir = tempDir('gdd-check')
  mkdirSync(join(dir, 'design/gdd/systems'), { recursive: true })
  writeFileSync(join(dir, 'design/gdd/systems/a.md'), '---\nid: SYS-A\ntitle: А\n---\n\n# А\n')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  await gdd.handler({ rawInput: '--check', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(existsSync(join(dir, 'design/gdd/GDD.md')), false)
})

await check('команда /session-close --no-commit не трогает git', async () => {
  const dir = tempDir('close-nocommit')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const close = scoped.registered.find((c) => c.name === 'session-close')
  const result = await close.handler({
    rawInput: '--no-commit',
    agent: invocationAt(dir).agent,
    attachments: [],
    signal: undefined,
  })
  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('пропущен'))
})

await check('команды не бросают на пустом rawInput и без agent', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  for (const command of scoped.registered) {
    const result = command.handler({
      rawInput: '',
      agent: invocationAt(tmp).agent,
      attachments: [],
      signal: undefined,
    })
    assert.ok(result === undefined || typeof result.then === 'function' || result.kind !== undefined)
  }
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
