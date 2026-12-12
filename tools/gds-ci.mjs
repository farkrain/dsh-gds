/**
 * Проверки для CI: подсчёт тестов и кодировка файлов.
 *
 * ПОЧЕМУ NODE, А НЕ BASH. Первая версия этих проверок была написана на bash
 * и падала на обеих платформах по разным причинам:
 *
 *   • `[ … ] && continue` под `bash -e` возвращает 1 и обрывает шаг;
 *   • `count=$(… | head -1)` под `-o pipefail` возвращает 1, когда `head`
 *     закрывает трубу раньше, чем `grep` дописал, — и шаг падает на пустом
 *     месте.
 *
 * Оба случая — не про наш код, а про тонкости bash. Node ведёт себя
 * одинаково на Ubuntu и Windows, и проверки можно запустить локально.
 *
 * Запуск:
 *   node tools/gds-ci.mjs --count      # прогнать наборы и посчитать проверки
 *   node tools/gds-ci.mjs --encoding   # UTF-8 без BOM, LF
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { audit } from './gds-readability.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/**
 * Нижняя граница числа проверок.
 *
 * Если наборы вдруг начнут проходить вхолостую — пустой цикл, ранний
 * `return`, сломанный импорт, — сумма упадёт. Без границы это выглядело бы
 * как зелёный прогон.
 */
export const MIN_CHECKS = 600

/** Разбирает вывод набора: сколько прошло, сколько пропущено, был ли провал. */
export function parseSuiteOutput(text) {
  const failed = /проверок провалено/.test(text)
  const passedMatch = /все проверки прошли: (\d+)/.exec(text)
  const skippedMatch = /пропущено (\d+)/.exec(text)
  return {
    failed,
    passed: passedMatch === null ? 0 : Number(passedMatch[1]),
    skipped: skippedMatch === null ? 0 : Number(skippedMatch[1]),
  }
}

/** Имена наборов: всё в `tests/`, кроме раннера `all.mjs` и общих модулей. */
export function suiteFiles(dir = join(ROOT, 'tests')) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.mjs') && name !== 'all.mjs' && !name.startsWith('_'))
    .sort()
}

/** Прогоняет все наборы. Возвращает сводку; не бросает при провале. */
export function countChecks(options = {}) {
  const dir = options.dir ?? join(ROOT, 'tests')
  const node = options.node ?? process.execPath
  const suites = []

  for (const name of suiteFiles(dir)) {
    const file = join(dir, name)
    let out = ''
    let code = 0
    try {
      out = execFileSync(node, [file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    } catch (error) {
      // Набор завершился с кодом 1 — это провал, а не сбой запуска.
      out = `${error.stdout ?? ''}${error.stderr ?? ''}`
      code = error.status ?? 1
    }
    const parsed = parseSuiteOutput(out)
    suites.push({ name, code, ...parsed, tail: out.trim().split('\n').slice(-3).join('\n') })
  }

  const total = suites.reduce((sum, s) => sum + s.passed, 0)
  const skipped = suites.reduce((sum, s) => sum + s.skipped, 0)
  const failed = suites.filter((s) => s.failed || s.code !== 0)
  return { total, skipped, suites, failed }
}

/**
 * Файлы репозитория, которые должны быть текстом в UTF-8 без BOM и с LF.
 *
 * Двоичные исключены: у PNG третий байт случайно совпадает с BOM, а `\r`
 * встречается в сжатых данных законно.
 */
export function textFiles(cwd = ROOT) {
  const tracked = execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8' })
  return tracked
    .split('\n')
    .filter((path) => path !== '')
    .filter((path) => !/\.(png|jpe?g|webp|ico|gif|zip|gz|pdf)$/i.test(path))
}

/** Проверяет один файл. Возвращает список нарушений. */
export function encodingProblems(file, cwd = ROOT) {
  let bytes
  try {
    bytes = readFileSync(join(cwd, file))
  } catch {
    return []
  }
  const problems = []
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    problems.push(`BOM: ${file}`)
  }
  // Только явный CRLF: одиночный CR в тексте почти не встречается, а в
  // двоичном мы уже не смотрим.
  const text = bytes.toString('utf8')
  if (text.includes('\r\n')) problems.push(`CRLF: ${file}`)
  return problems
}

/**
 * Команда `npm pack` в виде «программа + аргументы».
 *
 * На Windows `npm` — это `npm.cmd`, и Node не запускает `.cmd` без оболочки
 * (`spawnSync npm.cmd EINVAL`). Оболочка с аргументами даёт предупреждение
 * DEP0190 об экранировании. Поэтому ищется сам `npm-cli.js` и запускается
 * текущим Node — одинаково на обеих платформах.
 */
function npmPackCommand() {
  const nodeDir = dirname(process.execPath)
  const programFiles = process.env.ProgramFiles ?? ''
  const candidates = [
    // Рядом с текущим Node: обычная установка.
    join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    // Отдельная установка Node: DSH запускается своим рантаймом, а npm
    // лежит в системном Node — это нормальный случай, а не ошибка.
    programFiles === '' ? '' : join(programFiles, 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
  ].filter((path) => path !== '')

  for (const candidate of candidates) {
    if (existsSync(candidate)) return { program: process.execPath, prefix: [candidate] }
  }
  return null
}

/**
 * Проверка установки пакета из каталога репозитория.
 *
 * ЗАЧЕМ. Плагин ставится как пакет: `npm install` берёт только то, что
 * перечислено в `files` файла `package.json`. Забытый каталог не ломает
 * установку — она проходит успешно, — а плагин при загрузке не находит
 * модуль. Это выясняется у пользователя, а не в CI.
 *
 * Здесь собирается пакет, распаковывается во временный каталог и
 * проверяется, что все модули, которые импортирует точка входа, на месте.
 *
 * @returns список проблем; пустой — установка полная
 */
export function installProblems(options = {}) {
  const cwd = options.cwd ?? ROOT
  const work = mkdtempSync(join(tmpdir(), 'gds-install-'))
  const problems = []
  try {
    // `npm pack` уважает `files` — то же, что увидит пользователь.
    const npm = npmPackCommand()
    if (npm === null) return ['не найден npm-cli.js: собрать пакет нечем']

    let tarball = ''
    try {
      tarball = execFileSync(npm.program, [...npm.prefix, 'pack', '--silent', '--pack-destination', work], {
        cwd,
        encoding: 'utf8',
      }).trim()
    } catch (error) {
      return [`npm pack не выполнился: ${error instanceof Error ? error.message : String(error)}`]
    }

    const archive = join(work, tarball.split('\n').pop() ?? '')
    if (!existsSync(archive)) return [`архив не создан: ${tarball}`]

    execFileSync('tar', ['-xzf', archive, '-C', work], { cwd: work })
    const pkg = join(work, 'package')

    // Модули, которые импортирует точка входа, обязаны доехать до пакета.
    const entry = join(pkg, 'plugin', 'index.mjs')
    if (!existsSync(entry)) return ['в пакете нет plugin/index.mjs']

    const text = readFileSync(entry, 'utf8')
    for (const match of text.matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) {
      const target = join(pkg, 'plugin', match[1])
      if (!existsSync(target)) problems.push(`нет модуля: plugin/${match[1]}`)
    }

    // Каталоги, без которых плагин работает не полностью.
    for (const dir of ['rules', 'skills', 'templates', 'tools', 'godot', 'locale']) {
      if (!existsSync(join(pkg, dir))) problems.push(`нет каталога: ${dir}`)
    }
    for (const file of ['client.js', 'cordis.patch.yml', 'package.json']) {
      if (!existsSync(join(pkg, file))) problems.push(`нет файла: ${file}`)
    }

    // Точка входа должна импортироваться без запуска DSH.
    try {
      execFileSync(process.execPath, ['-e', "import('./plugin/index.mjs').then(m => { if (typeof m.apply !== 'function') process.exit(3) })"], {
        cwd: pkg,
        encoding: 'utf8',
        stdio: 'pipe',
      })
    } catch (error) {
      problems.push(`точка входа не импортируется: ${error instanceof Error ? error.message : String(error)}`)
    }

    return problems
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function main(argv) {
  const mode = argv[0] ?? '--count'

  if (mode === '--count') {
    const result = countChecks()
    for (const suite of result.suites) {
      if (suite.failed || suite.code !== 0) {
        console.log(`FAIL: ${suite.name}`)
        console.log(suite.tail)
      }
    }
    console.log(`проверок: ${result.total} в ${result.suites.length} наборах, пропущено: ${result.skipped}`)
    if (result.failed.length > 0) {
      console.log(`наборов с провалом: ${result.failed.length}`)
      return 1
    }
    if (result.total < MIN_CHECKS) {
      console.log(`ПОДОЗРИТЕЛЬНО: проверок меньше ${MIN_CHECKS}`)
      return 1
    }
    return 0
  }

  if (mode === '--encoding') {
    const problems = textFiles().flatMap((file) => encodingProblems(file))
    if (problems.length > 0) {
      for (const problem of problems) console.log(problem)
      return 1
    }
    console.log('кодировка и переводы строк в порядке')
    return 0
  }

  if (mode === '--install') {
    const problems = installProblems()
    if (problems.length > 0) {
      for (const problem of problems) console.log(problem)
      return 1
    }
    console.log('пакет собирается и импортируется целиком')
    return 0
  }

  if (mode === '--readability') {
    // Понятность — проверяемое свойство, а не лозунг: короткое описание,
    // без флагов, без жаргона, а если термин остался — рядом объяснение.
    const result = audit()
    const jargon = result.rows.filter((row) => row.jargon.length > 0)
    const unexplained = result.rows.filter((row) => row.unexplained.length > 0)
    const long = result.rows.filter((row) => row.kind === 'описание команды' && row.text.length > 70)

    for (const row of jargon) console.log(`жаргон: ${row.where} — ${row.jargon.join(', ')}`)
    for (const row of unexplained) console.log(`без объяснения: ${row.where} — ${row.unexplained.join(', ')}`)
    for (const row of long) console.log(`длинное описание: ${row.where} — ${row.text.length} символов`)

    console.log(
      `текстов: ${result.summary.total}, с жаргоном: ${result.summary.withJargon}, ` +
        `без объяснения: ${result.summary.withUnexplained}`,
    )
    if (jargon.length > 0 || unexplained.length > 0 || long.length > 0) return 1
    console.log('тексты понятны: без жаргона, термины объяснены')
    return 0
  }

  console.error(`Неизвестный режим: ${mode}. Ожидается --count, --encoding, --install или --readability.`)
  return 2
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('gds-ci.mjs')) {
  process.exitCode = main(process.argv.slice(2))
}
