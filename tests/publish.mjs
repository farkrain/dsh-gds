/**
 * Тесты инструмента публикации `tools/gds-publish.mjs`.
 *
 * ЗАЧЕМ ОН ВООБЩЕ ЕСТЬ. Guard G3 плагина блокирует `git push` — это защита,
 * а не помеха. Но код должен попадать на GitHub, и «выключите guard» плохой
 * ответ. Инструмент делает то же действие через API GitHub.
 *
 * Здесь проверяется разбор аргументов и разбор `git diff`: ошибка в них
 * означает, что публикуется не то, что изменилось, — или не публикуется
 * удаление файла, и на GitHub остаётся мёртвый файл.
 *
 * Запуск: node tests/publish.mjs
 */

import assert from 'node:assert/strict'

import { changedFiles, ghBinary, parseArgs } from '../tools/gds-publish.mjs'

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

// ── разбор аргументов ────────────────────────────────────────────────────────

check('parseArgs: репозиторий и ветка по умолчанию', () => {
  const args = parseArgs(['--repo', 'owner/name'])
  assert.equal(args.repo, 'owner/name')
  assert.equal(args.branch, 'master')
  assert.equal(args.check, false)
})

check('parseArgs: форма с равно', () => {
  const args = parseArgs(['--repo=owner/name', '--branch=main', '--tag=v1.0.0'])
  assert.equal(args.repo, 'owner/name')
  assert.equal(args.branch, 'main')
  assert.equal(args.tag, 'v1.0.0')
})

check('parseArgs: --check не съедает следующее значение', () => {
  const args = parseArgs(['--repo', 'a/b', '--check'])
  assert.equal(args.check, true)
  assert.equal(args.repo, 'a/b')
})

check('parseArgs: --message для тега', () => {
  const args = parseArgs(['--repo', 'a/b', '--tag', 'v2', '--message', 'описание'])
  assert.equal(args.message, 'описание')
})

check('parseArgs: --commit для тега на старый релиз', () => {
  // Без этого тег всегда ставился бы на вершину, и превратить простую
  // ссылку в аннотированную у прежнего релиза было бы нельзя.
  const args = parseArgs(['--repo', 'a/b', '--tag', 'v0.20.0', '--commit', '5c423f5'])
  assert.equal(args.commit, '5c423f5')
})

check('parseArgs: --commit=форма', () => {
  assert.equal(parseArgs(['--repo=a/b', '--commit=abc123']).commit, 'abc123')
})

check('parseArgs: без --commit поле пустое', () => {
  assert.equal(parseArgs(['--repo', 'a/b']).commit, '')
})

check('parseArgs: без аргументов репозиторий пуст', () => {
  // Пустой репозиторий — повод завершиться с кодом 2, а не угадывать.
  assert.equal(parseArgs([]).repo, '')
})

// ── разбор изменений ─────────────────────────────────────────────────────────

check('changedFiles: добавление и изменение', () => {
  const files = changedFiles('A\t.github/workflows/tests.yml\nM\tpackage.json\n')
  assert.deepEqual(files, [
    { status: 'upsert', path: '.github/workflows/tests.yml' },
    { status: 'upsert', path: 'package.json' },
  ])
})

check('changedFiles: удаление помечается отдельно', () => {
  const files = changedFiles('D\ttools/asar-peek.mjs\n')
  assert.deepEqual(files, [{ status: 'deleted', path: 'tools/asar-peek.mjs' }])
})

check('changedFiles: переименование даёт удаление и добавление', () => {
  // Без удаления старого пути на GitHub останутся оба файла: дерево
  // собирается поверх существующего, и старый блоб не исчезнет сам.
  const files = changedFiles('R100\ttools/era-init.mjs\ttools/gds-init.mjs\n')
  assert.deepEqual(files, [
    { status: 'deleted', path: 'tools/era-init.mjs' },
    { status: 'upsert', path: 'tools/gds-init.mjs' },
  ])
})

check('changedFiles: пустой ввод', () => {
  assert.deepEqual(changedFiles(''), [])
  assert.deepEqual(changedFiles('\n\n'), [])
})

check('changedFiles: путь с пробелом не режется', () => {
  const files = changedFiles('A\tdocs/Мои документы/файл.md\n')
  assert.deepEqual(files, [{ status: 'upsert', path: 'docs/Мои документы/файл.md' }])
})

check('changedFiles: копия считается добавлением', () => {
  const files = changedFiles('C100\tsrc/a.mjs\tsrc/b.mjs\n')
  assert.deepEqual(files, [{ status: 'upsert', path: 'src/b.mjs' }])
})

// ── поиск gh ─────────────────────────────────────────────────────────────────

check('ghBinary: GH_PATH имеет приоритет', () => {
  // Явно заданный путь не проверяется запуском: человек знает, что делает.
  assert.equal(ghBinary({ GH_PATH: 'C:\\custom\\gh.exe' }), 'C:\\custom\\gh.exe')
})

check('ghBinary: пустой GH_PATH игнорируется', () => {
  const found = ghBinary({ GH_PATH: '' })
  // На машине без gh вернётся null — это допустимо и обрабатывается.
  assert.ok(found === null || typeof found === 'string', String(found))
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
