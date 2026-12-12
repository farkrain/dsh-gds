/**
 * Тесты сканирования проекта при импорте (ТЗ §13.2).
 *
 * Главное, что проверяется: сканирование ничего не пишет и не врёт. Отчёт
 * «что нашёл» читает человек перед импортом, поэтому ошибка здесь дороже,
 * чем где-либо ещё: она ведёт к решению на неверных данных.
 *
 * Отдельно проверяется, что тулчейны не считаются содержимым проекта —
 * на живом проекте `tools/` содержал android-sdk, go, mingw64 и pgdata,
 * 88 000 файлов, из-за чего отчёт превращался в «файлов: 30001».
 *
 * Запуск: node tests/scan.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ENGINE_MARKERS,
  LANGUAGES,
  SKIP_DIRS,
  describeScan,
  proposeDocuments,
  readGitBranch,
  scanProject,
} from '../plugin/scan.mjs'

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-era-scan-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

let counter = 0
function tempDir() {
  counter += 1
  const dir = join(tmp, `case-${counter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Создаёт файл с каталогами. */
function put(dir, path, content = '') {
  const full = join(dir, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

// ── пустой каталог ───────────────────────────────────────────────────────────

check('scanProject: пустой каталог — нули, без падения', () => {
  const scan = scanProject(tempDir())
  assert.equal(scan.files, 0)
  assert.equal(scan.dirs, 0)
  assert.equal(scan.engine, null)
  assert.equal(scan.git, false)
  assert.deepEqual(scan.docs, [])
})

check('scanProject: несуществующий каталог не бросает', () => {
  const scan = scanProject(join(tmp, 'нет-такого'))
  assert.equal(scan.files, 0)
})

check('scanProject: пустой путь не бросает', () => {
  assert.equal(scanProject('').files, 0)
  assert.equal(scanProject(undefined).files, 0)
})

// ── языки ────────────────────────────────────────────────────────────────────

check('scanProject: считает языки по расширениям', () => {
  const dir = tempDir()
  put(dir, 'a.gd')
  put(dir, 'b.gd')
  put(dir, 'c.py')
  put(dir, 'src/d.js')
  const scan = scanProject(dir)
  assert.equal(scan.languages.GDScript, 2)
  assert.equal(scan.languages.Python, 1)
  assert.equal(scan.languages.JavaScript, 1)
})

check('scanProject: файлы без расширения не попадают в языки', () => {
  const dir = tempDir()
  put(dir, 'Makefile')
  put(dir, 'LICENSE')
  const scan = scanProject(dir)
  assert.equal(Object.keys(scan.languages).length, 0)
  assert.equal(scan.files, 2)
})

check('все языки объявлены с расширениями', () => {
  for (const [language, extensions] of Object.entries(LANGUAGES)) {
    assert.ok(Array.isArray(extensions) && extensions.length > 0, language)
    for (const extension of extensions) assert.ok(extension.startsWith('.'), `${language}: ${extension}`)
  }
})

// ── движок ───────────────────────────────────────────────────────────────────

check('scanProject: Godot узнаётся по project.godot', () => {
  const dir = tempDir()
  put(dir, 'project.godot', 'config_version=5\n\n[application]\n\nconfig/features=PackedStringArray("4.4")\n')
  const scan = scanProject(dir)
  assert.equal(scan.engine, 'Godot')
  assert.equal(scan.engineVersion, '4.4')
})

check('scanProject: версия Godot без features не выдумывается', () => {
  const dir = tempDir()
  put(dir, 'project.godot', 'config_version=5\n')
  const scan = scanProject(dir)
  assert.equal(scan.engine, 'Godot')
  assert.equal(scan.engineVersion, '')
})

check('scanProject: Unity узнаётся по ProjectVersion.txt', () => {
  const dir = tempDir()
  put(dir, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 2022.3.10f1\n')
  const scan = scanProject(dir)
  assert.equal(scan.engine, 'Unity')
  assert.equal(scan.engineVersion, '2022.3.10f1')
})

check('scanProject: Unreal узнаётся по .uproject', () => {
  const dir = tempDir()
  put(dir, 'Game.uproject', '{}')
  assert.equal(scanProject(dir).engine, 'Unreal')
})

check('маркеры движков объявлены', () => {
  assert.ok(ENGINE_MARKERS.length >= 4)
  for (const [marker, engine] of ENGINE_MARKERS) {
    assert.equal(typeof marker, 'string')
    assert.equal(typeof engine, 'string')
  }
})

// ── git ──────────────────────────────────────────────────────────────────────

check('readGitBranch: обычная ветка', () => {
  const dir = tempDir()
  put(dir, 'HEAD', 'ref: refs/heads/master\n')
  assert.equal(readGitBranch(join(dir, 'HEAD')), 'master')
})

check('readGitBranch: отсоединённый HEAD', () => {
  const dir = tempDir()
  put(dir, 'HEAD', 'a1b2c3d4e5f6a7b8c9d0\n')
  const branch = readGitBranch(join(dir, 'HEAD'))
  assert.ok(branch.includes('отсоединён'), branch)
  assert.ok(branch.includes('a1b2c3d'), branch)
})

check('readGitBranch: нет файла — пустая строка', () => {
  assert.equal(readGitBranch(join(tmp, 'нет-HEAD')), '')
})

check('scanProject: наличие .git определяется', () => {
  const dir = tempDir()
  put(dir, '.git/HEAD', 'ref: refs/heads/main\n')
  const scan = scanProject(dir)
  assert.equal(scan.git, true)
  assert.equal(scan.gitBranch, 'main')
})

// ── пропуск служебного ───────────────────────────────────────────────────────

check('scanProject: тулчейны не считаются содержимым проекта', () => {
  const dir = tempDir()
  put(dir, 'src/main.gd')
  put(dir, 'tools/android-sdk/a.jar')
  put(dir, 'tools/mingw64/b.exe')
  put(dir, 'tools/pgdata/c.dat')
  put(dir, 'var/log.txt')
  put(dir, 'node_modules/pkg/index.js')
  const scan = scanProject(dir)
  assert.equal(scan.files, 1, `посчитано: ${scan.files}`)
  assert.ok(scan.skipped.includes('tools/android-sdk'), JSON.stringify(scan.skipped))
  assert.ok(scan.skipped.includes('var'))
})

check('scanProject: пропущенное перечисляется в отчёте', () => {
  const dir = tempDir()
  put(dir, 'a.gd')
  put(dir, 'node_modules/x.js')
  const scan = scanProject(dir)
  const text = describeScan(scan)
  assert.ok(text.includes('Не считалось'), text)
  assert.ok(text.includes('node_modules'), text)
})

check('список пропуска содержит служебное и тулчейны', () => {
  for (const name of ['.git', 'node_modules', 'var', 'android-sdk', 'gopath', 'pgdata']) {
    assert.ok(SKIP_DIRS.includes(name), `нет ${name}`)
  }
})

check('scanProject: предел обхода помечается', () => {
  const dir = tempDir()
  for (let i = 0; i < 20; i += 1) put(dir, `f${i}.gd`)
  const scan = scanProject(dir, { limit: 5 })
  assert.equal(scan.truncated, true)
})

// ── документы и тесты ────────────────────────────────────────────────────────

check('scanProject: документы находятся по имени', () => {
  const dir = tempDir()
  put(dir, 'README.md')
  put(dir, 'docs/some.md')
  put(dir, 'GDD-2026.md')
  const scan = scanProject(dir)
  assert.ok(scan.docs.includes('README.md'))
  assert.ok(scan.docs.includes('docs/some.md'))
  assert.ok(scan.docs.includes('GDD-2026.md'))
})

check('scanProject: тестовые каталоги и файлы', () => {
  const dir = tempDir()
  put(dir, 'tests/a.gd')
  put(dir, 'spec/b.js')
  put(dir, 'src/combat.test.mjs')
  const scan = scanProject(dir)
  assert.ok(scan.tests.includes('tests/'), JSON.stringify(scan.tests))
  assert.ok(scan.tests.includes('spec/'))
  assert.ok(scan.tests.includes('src/combat.test.mjs'))
})

check('scanProject: пакетные файлы', () => {
  const dir = tempDir()
  put(dir, 'package.json', '{}')
  put(dir, 'go.mod', 'module x')
  const scan = scanProject(dir)
  assert.ok(scan.packageFiles.includes('package.json'))
  assert.ok(scan.packageFiles.includes('go.mod'))
})

// ── отчёт ────────────────────────────────────────────────────────────────────

check('describeScan: пустая папка называется пустой', () => {
  const text = describeScan({ files: 0, dirs: 0, topLevel: [], languages: {}, docs: [], tests: [] })
  assert.equal(text, 'Папка пустая.')
})

check('describeScan: называет файлы, языки, движок, git', () => {
  const text = describeScan({
    files: 12,
    dirs: 3,
    topLevel: ['src/', 'docs/'],
    languages: { GDScript: 8, Markdown: 4 },
    engine: 'Godot',
    engineVersion: '4.4',
    docs: ['README.md'],
    tests: ['tests/'],
    git: true,
    gitBranch: 'master',
    packageFiles: [],
    skipped: [],
    truncated: false,
  })
  assert.ok(text.includes('Файлов: 12'), text)
  assert.ok(text.includes('GDScript (8)'), text)
  assert.ok(text.includes('Godot 4.4'), text)
  assert.ok(text.includes('ветка master'), text)
  assert.ok(text.includes('Документы: 1'), text)
  assert.ok(text.includes('Тесты: 1'), text)
})

check('describeScan: отсутствие движка и git называется', () => {
  const text = describeScan({
    files: 1,
    dirs: 0,
    topLevel: [],
    languages: {},
    engine: null,
    engineVersion: '',
    docs: [],
    tests: [],
    git: false,
    packageFiles: [],
    skipped: [],
    truncated: false,
  })
  assert.ok(text.includes('Движок: не определён'), text)
  assert.ok(text.includes('Git: нет'), text)
  assert.ok(text.includes('Кода не найдено'), text)
})

check('describeScan: обрезка обхода упоминается', () => {
  const text = describeScan({
    files: 5,
    dirs: 1,
    topLevel: [],
    languages: {},
    engine: null,
    engineVersion: '',
    docs: [],
    tests: [],
    git: false,
    packageFiles: [],
    skipped: [],
    truncated: true,
  })
  assert.ok(text.includes('обход остановлен'), text)
})

// ── предложение документов ───────────────────────────────────────────────────

check('proposeDocuments: в пустом проекте предлагает четыре документа', () => {
  const proposal = proposeDocuments({ docs: [] })
  assert.equal(proposal.proposals.length, 4)
  const files = proposal.proposals.map((item) => item.file)
  assert.deepEqual(files, ['docs/SPEC.md', 'docs/PLAN.md', 'design/gdd/INDEX.md', 'STATE.md'])
})

check('proposeDocuments: каждый пункт объясняет, зачем он', () => {
  const proposal = proposeDocuments({ docs: [] })
  for (const item of proposal.proposals) {
    assert.ok(typeof item.why === 'string' && item.why.length > 15, item.file)
    assert.ok(item.why.endsWith('.'), item.why)
  }
})

check('proposeDocuments: существующие документы не предлагаются', () => {
  const proposal = proposeDocuments({ docs: ['docs/SPEC.md', 'STATE.md', 'design/gdd/INDEX.md'] })
  assert.equal(proposal.proposals.length, 1)
  assert.equal(proposal.proposals[0].file, 'docs/PLAN.md')
})

check('proposeDocuments: всё есть — предложений нет', () => {
  const proposal = proposeDocuments({
    docs: ['docs/SPEC.md', 'docs/PLAN.md', 'design/gdd/INDEX.md', 'STATE.md'],
  })
  assert.deepEqual(proposal.proposals, [])
})

check('proposeDocuments: существующие документы для чтения перечисляются', () => {
  const proposal = proposeDocuments({ docs: ['README.md', 'GDD.md', 'src/a.gd'] })
  assert.ok(proposal.existing.includes('README.md'))
  assert.ok(proposal.existing.includes('GDD.md'))
  assert.ok(!proposal.existing.includes('src/a.gd'))
})

check('proposeDocuments: ничего не создаёт', () => {
  const dir = tempDir()
  put(dir, 'a.gd')
  const before = scanProject(dir)
  proposeDocuments(before)
  const after = scanProject(dir)
  assert.equal(after.files, before.files)
})

// ── сканирование ничего не пишет ─────────────────────────────────────────────

check('scanProject: на диске ничего не меняется', () => {
  const dir = tempDir()
  put(dir, 'src/main.gd', 'код')
  const before = existsSync(join(dir, 'STATE.md'))
  scanProject(dir)
  assert.equal(existsSync(join(dir, 'STATE.md')), before)
  assert.equal(existsSync(join(dir, 'docs/SPEC.md')), false)
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
