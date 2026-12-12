/**
 * Тесты проверок CI: подсчёт наборов и кодировка файлов.
 *
 * ПОЧЕМУ ЭТО ОТДЕЛЬНЫЙ НАБОР. Счётчик проверок сам может соврать: набор,
 * который не печатает сводку в общем формате, просто не попадает в сумму —
 * и «691 проверка» тихо теряет его проверки. Именно так и случилось с
 * `g1check.mjs`: он печатал «G1 корректен» и в счёт не входил.
 *
 * Здесь проверяется в том числе это: каждый набор обязан печатать сводку.
 *
 * Запуск: node tests/ci.mjs
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { MIN_CHECKS, encodingProblems, parseSuiteOutput, suiteFiles } from '../tools/gds-ci.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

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

// ── разбор вывода набора ─────────────────────────────────────────────────────

check('parseSuiteOutput: успешный набор', () => {
  const result = parseSuiteOutput('ok   что-то\n\nвсе проверки прошли: 42\n')
  assert.equal(result.failed, false)
  assert.equal(result.passed, 42)
  assert.equal(result.skipped, 0)
})

check('parseSuiteOutput: провал распознаётся', () => {
  const result = parseSuiteOutput('FAIL x\n\n3 проверок провалено, 7 прошло\n')
  assert.equal(result.failed, true)
  assert.equal(result.passed, 0)
})

check('parseSuiteOutput: пропуски по платформе считаются', () => {
  const result = parseSuiteOutput('все проверки прошли: 27 (пропущено 2 — платформа)\n')
  assert.equal(result.passed, 27)
  assert.equal(result.skipped, 2)
})

check('parseSuiteOutput: пустой вывод не считается успехом', () => {
  // Набор, который ничего не напечатал, не должен давать «0 проверок, всё
  // хорошо»: это скрытый пропуск, а не прогон.
  const result = parseSuiteOutput('')
  assert.equal(result.passed, 0)
  assert.equal(result.failed, false)
})

// ── состав наборов ───────────────────────────────────────────────────────────

check('suiteFiles: раннер и общие модули исключены', () => {
  const files = suiteFiles()
  assert.ok(!files.includes('all.mjs'), 'all.mjs — раннер, не набор')
  assert.ok(!files.some((name) => name.startsWith('_')), 'общие модули не наборы')
  assert.ok(files.includes('smoke.mjs'), 'обычный набор должен быть в списке')
})

check('suiteFiles: список отсортирован', () => {
  const files = suiteFiles()
  const sorted = [...files].sort()
  assert.deepEqual(files, sorted)
})

check('MIN_CHECKS: граница не ниже фактического числа', () => {
  // Граница нужна, чтобы вырождение наборов в пустые циклы было видно.
  // Слишком высокая — ложные падения; слишком низкая — бесполезна.
  assert.ok(MIN_CHECKS >= 400, `слишком низкая: ${MIN_CHECKS}`)
  assert.ok(MIN_CHECKS <= 691, `выше текущего числа: ${MIN_CHECKS}`)
})

// ── каждый набор печатает сводку ─────────────────────────────────────────────

check('каждый набор печатает сводку в общем формате', () => {
  // Набор без сводки выпадает из счёта CI: его проверки не проверяются
  // никем. Так пропал g1check.mjs — печатал «G1 корректен» и не считался.
  //
  // Проверка статическая, по исходнику: запускать все наборы отсюда нельзя —
  // этот файл сам входит в их число и вызовет себя бесконечно. Проверено:
  // первая версия ушла в рекурсию и не завершилась за пять минут.
  const silent = []
  for (const name of suiteFiles()) {
    const text = readFileSync(join(ROOT, 'tests', name), 'utf8')
    if (!/все проверки прошли: \$\{/.test(text) && !/проверок провалено/.test(text)) {
      silent.push(name)
    }
  }
  assert.deepEqual(silent, [], `наборы без сводки: ${silent.join(', ')}`)
})

// ── кодировка ────────────────────────────────────────────────────────────────

check('encodingProblems: чистый файл без нарушений', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-ci-'))
  try {
    writeFileSync(join(dir, 'ok.md'), '# Заголовок\nтекст\n', 'utf8')
    assert.deepEqual(encodingProblems('ok.md', dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('encodingProblems: BOM найден', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-ci-'))
  try {
    // BOM в package.json уже один раз делал пакет невидимым для DSH.
    writeFileSync(join(dir, 'bom.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')]))
    const problems = encodingProblems('bom.json', dir)
    assert.equal(problems.length, 1, problems.join('; '))
    assert.ok(problems[0].startsWith('BOM'), problems[0])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('encodingProblems: CRLF найден', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-ci-'))
  try {
    writeFileSync(join(dir, 'crlf.md'), 'первая\r\nвторая\r\n', 'utf8')
    const problems = encodingProblems('crlf.md', dir)
    assert.equal(problems.length, 1, problems.join('; '))
    assert.ok(problems[0].startsWith('CRLF'), problems[0])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('encodingProblems: отсутствующий файл не роняет проверку', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-ci-'))
  try {
    assert.deepEqual(encodingProblems('нет-такого.md', dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
