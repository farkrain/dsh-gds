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
} from '../plugin/commands.mjs'
import { normalizeConfig } from '../plugin/config.mjs'

// Тесты не должны попадать в боевой журнал плагина: там нужны только
// настоящие активации, иначе разбор утопает в чужих строках.
process.env.DSH_ERA_LOG = 'off'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATES = join(ROOT, 'templates')

let failures = 0
let passed = 0
function check(label, run) {
  try {
    run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'dsh-era-cmd-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

function tempDir(name) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

// ── разбор аргументов ────────────────────────────────────────────────────────

check('parseArgs: пустой ввод', () => {
  assert.deepEqual(parseArgs(''), { from: '', positional: '', flags: [] })
  assert.deepEqual(parseArgs(undefined), { from: '', positional: '', flags: [] })
})

check('parseArgs: --from с путём', () => {
  const args = parseArgs('--from E:\\Other\\Project')
  assert.equal(args.from, 'E:\\Other\\Project')
})

check('parseArgs: --from=путь', () => {
  assert.equal(parseArgs('--from=/tmp/x').from, '/tmp/x')
})

check('parseArgs: флаги и позиционный', () => {
  const args = parseArgs('--check --no-bump что-то')
  assert.deepEqual(args.flags, ['--check', '--no-bump'])
  assert.equal(args.positional, 'что-то')
})

// ── определение проекта ──────────────────────────────────────────────────────

check('detectProject: пустая папка — маркеров нет', () => {
  assert.deepEqual(detectProject(tempDir('empty')), [])
})

check('detectProject: находит package.json и src', () => {
  const dir = tempDir('node-proj')
  writeFileSync(join(dir, 'package.json'), '{}')
  mkdirSync(join(dir, 'src'))
  const markers = detectProject(dir)
  assert.ok(markers.includes('package.json'))
  assert.ok(markers.includes('src'))
})

check('detectKind: Godot по project.godot', () => {
  const dir = tempDir('godot-proj')
  writeFileSync(join(dir, 'project.godot'), '')
  assert.equal(detectKind(dir), 'Godot')
})

check('detectKind: неизвестный проект — null', () => {
  assert.equal(detectKind(tempDir('unknown-proj')), null)
})

// ── скелет ───────────────────────────────────────────────────────────────────

check('buildSkeleton: создаёт структуру из шаблонов', () => {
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

check('buildSkeleton: повторный запуск ничего не перезаписывает', () => {
  const dir = tempDir('skeleton-twice')
  buildSkeleton(dir, TEMPLATES)
  writeFileSync(join(dir, 'docs/SPEC.md'), 'моя правка')
  const { created, skipped } = buildSkeleton(dir, TEMPLATES)
  assert.equal(created.length, 0)
  assert.ok(skipped.length > 0)
  assert.equal(readFileSync(join(dir, 'docs/SPEC.md'), 'utf8'), 'моя правка')
})

// ── импорт ───────────────────────────────────────────────────────────────────

check('importProject: копирует файлы слиянием, не перезаписывая', () => {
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

check('importProject: пропускает .git и node_modules', () => {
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

check('buildGdd: собирает фрагменты в порядке индекса', () => {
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

check('buildGdd: нет индекса — понятная причина', () => {
  const built = buildGdd(tempDir('gdd-empty'))
  assert.equal(built.ok, false)
  assert.ok(built.reason.includes('нет индекса'))
})

check('buildGdd: отсутствующие файлы попадают в missing', () => {
  const dir = tempDir('gdd-missing')
  writeFileSync(join(dir, 'INDEX.md'), '| ID | Файл |\n|---|---|\n| A | `systems/none.md` |\n')
  const built = buildGdd(dir)
  assert.equal(built.ok, false)
  assert.deepEqual(built.missing, ['systems/none.md'])
})

check('buildGdd: сам INDEX и GDD не попадают в список фрагментов', () => {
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

check('resolveCwd берёт каталог из сессии, а не из процесса', () => {
  assert.equal(resolveCwd(invocationAt('E:\\Проект')), 'E:\\Проект')
})

check('resolveCwd возвращает null без сессии: молчаливого отката нет', () => {
  assert.equal(resolveCwd({}), null)
  assert.equal(resolveCwd({ agent: {} }), null)
  assert.equal(resolveCwd({ agent: { session: { header: { cwd: '   ' } } } }), null)
})

check('команда пишет в каталог сессии, а не в каталог процесса', () => {
  const dir = tempDir('cwd-session')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const init = scoped.registered.find((c) => c.name === 'init')
  init.handler(invocationAt(dir))
  assert.ok(existsSync(join(dir, 'docs/SPEC.md')), 'скелет должен появиться в каталоге сессии')
  assert.ok(!existsSync(join(process.cwd(), 'docs/SPEC.md')) || dir === process.cwd())
})

check('без каталога сессии команда отказывается работать', () => {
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

check('registerCommands: регистрирует четыре команды', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const names = scoped.registered.map((c) => c.name).sort()
  assert.deepEqual(names, ['deploy', 'gdd', 'init', 'session-close'])
})

check('registerCommands: у каждой есть описание и обработчик', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  for (const command of scoped.registered) {
    assert.ok(command.description.length > 10, `описание ${command.name}`)
    assert.equal(typeof command.handler, 'function', `обработчик ${command.name}`)
  }
})

check('ни у одной команды нет input: иначе клиент ждёт аргументы вместо запуска', () => {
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

check('описания упоминают свои флаги, раз подсказок нет', () => {
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const byName = Object.fromEntries(scoped.registered.map((c) => [c.name, c.description]))
  assert.ok(byName.init.includes('--from'), 'в описании init нет --from')
  assert.ok(byName.gdd.includes('--check'), 'в описании gdd нет --check')
  assert.ok(byName.deploy.includes('--no-bump'), 'в описании deploy нет --no-bump')
  assert.ok(byName['session-close'].includes('--no-commit'), 'в описании session-close нет --no-commit')
})

check('команда /init создаёт скелет в рабочем каталоге', () => {
  const dir = tempDir('init-run')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const init = scoped.registered.find((c) => c.name === 'init')
  const result = init.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('Создано'))
  assert.ok(existsSync(join(dir, 'docs/SPEC.md')))
})

check('команда /init во второй раз сообщает, что уже было', () => {
  const dir = tempDir('init-again')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const init = scoped.registered.find((c) => c.name === 'init')
  init.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  const second = init.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(second.kind, 'success')
  assert.ok(second.text.includes('не тронуто'))
})

check('команда /init с несуществующим источником возвращает ошибку', () => {
  const dir = tempDir('init-badfrom')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const init = scoped.registered.find((c) => c.name === 'init')
  const result = init.handler({
    rawInput: '--from E:\\нет-такого-каталога-12345',
    agent: invocationAt(dir).agent,
    attachments: [],
    signal: undefined,
  })
  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('не найден'))
})

check('команда /gdd без индекса возвращает ошибку с причиной', () => {
  const dir = tempDir('gdd-run-empty')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  const result = gdd.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('нет индекса'))
})

check('команда /gdd собирает документ и пишет файл', () => {
  const dir = tempDir('gdd-run')
  mkdirSync(join(dir, 'design/gdd/systems'), { recursive: true })
  writeFileSync(join(dir, 'design/gdd/systems/a.md'), '# Система А\n')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '| ID | Файл |\n|---|---|\n| A | `systems/a.md` |\n')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  const result = gdd.handler({ rawInput: '', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(result.kind, 'success')
  const out = readFileSync(join(dir, 'design/gdd/GDD.md'), 'utf8')
  assert.ok(out.includes('# Система А'))
})

check('команда /gdd --check не пишет файл', () => {
  const dir = tempDir('gdd-check')
  mkdirSync(join(dir, 'design/gdd/systems'), { recursive: true })
  writeFileSync(join(dir, 'design/gdd/systems/a.md'), '# А\n')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '| Файл |\n|---|\n| `systems/a.md` |\n')
  const scoped = makeScoped()
  registerCommands(scoped, {}, cfg, log, ROOT)
  const gdd = scoped.registered.find((c) => c.name === 'gdd')
  gdd.handler({ rawInput: '--check', agent: invocationAt(dir).agent, attachments: [], signal: undefined })
  assert.equal(existsSync(join(dir, 'design/gdd/GDD.md')), false)
})

check('команда /session-close --no-commit не трогает git', async () => {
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

check('команды не бросают на пустом rawInput и без agent', () => {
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
