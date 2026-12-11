/**
 * Сборка GDD: markdown-документ и PDF.
 *
 * Запуск:
 *   node tools/gdd-build.mjs [--target <каталог>] [--no-pdf] [--quiet]
 *
 *   --target  корень проекта (по умолчанию текущий каталог)
 *   --no-pdf  собрать только GDD.md
 *   --quiet   не печатать список фрагментов
 *
 * Что делает (ТЗ §14.4):
 *   • собирает фрагменты в порядке INDEX.md;
 *   • вырезает frontmatter и служебные разделы;
 *   • пишет GDD.md и GDD.pdf рядом с индексом;
 *   • сначала гоняет проверку расхождений и не собирает при ошибках.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { buildGdd, checkDocs, renderDocument } from '../plugin/docs.mjs'
import { findBrowser, printArguments } from '../plugin/pdf.mjs'

function parseArgs(argv) {
  const out = { target: '', pdf: true, quiet: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' || arg === '-Target') {
      out.target = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg.startsWith('--target=')) {
      out.target = arg.slice('--target='.length)
      continue
    }
    if (arg === '--no-pdf') out.pdf = false
    if (arg === '--quiet' || arg === '-q') out.quiet = true
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve(args.target === '' ? process.cwd() : args.target)
  const docsRoot = join(root, 'design', 'gdd')

  if (!existsSync(docsRoot)) {
    console.error(`Нет каталога документации: ${docsRoot}`)
    console.error('Разверните структуру: node tools/era-init.mjs --target <каталог>')
    return 2
  }

  // Сначала расхождения: собирать документ с битыми ссылками незачем.
  const check = checkDocs(docsRoot)
  const errors = check.findings.filter((item) => item.level === 'error')
  if (errors.length > 0) {
    console.error(`Сборка остановлена: ${errors.length} ошибок в документации.`)
    for (const item of errors) console.error(`  ${item.where}: ${item.message}`)
    console.error('')
    console.error('Подробный отчёт: node tools/gdd-check.mjs')
    return 1
  }

  const built = buildGdd(docsRoot)
  if (!built.ok) {
    console.error(`Сборка не выполнена: ${built.reason}`)
    return 1
  }

  const mdPath = join(docsRoot, 'GDD.md')
  writeFileSync(mdPath, built.text, 'utf8')

  const lines = []
  lines.push(`Собрано фрагментов: ${built.count}`)
  if (!args.quiet) {
    for (const file of built.files) lines.push(`  + ${file}`)
  }
  if (built.missing.length > 0) {
    lines.push(`Отсутствуют: ${built.missing.length}`)
    for (const file of built.missing) lines.push(`  ? ${file}`)
  }
  lines.push(`Документ: ${mdPath} (${built.text.length} символов)`)

  if (args.pdf) {
    const browser = findBrowser()
    if (browser === null) {
      lines.push('PDF: браузер не найден (Edge или Chrome). Документ собран только в markdown.')
    } else {
      // HTML для печати — промежуточный файл: держим его вне проекта,
      // чтобы не засорять репозиторий артефактом сборки.
      const htmlPath = join(tmpdir(), `era-gdd-print-${process.pid}.html`)
      const pdfPath = join(docsRoot, 'GDD.pdf')
      writeFileSync(htmlPath, renderDocument('GDD', built.text), 'utf8')

      const run = spawnSync(browser, printArguments(htmlPath, pdfPath), {
        encoding: 'utf8',
        timeout: 120000,
      })
      try {
        rmSync(htmlPath, { force: true })
      } catch {
        /* временный файл останется в системном каталоге, это не ошибка сборки */
      }
      if (existsSync(pdfPath)) {
        lines.push(`PDF: ${pdfPath}`)
      } else {
        const detail = (run.stderr ?? '').trim().slice(0, 200)
        lines.push(`PDF: не создан (код ${run.status}). ${detail}`)
      }
    }
  } else {
    lines.push('PDF: пропущен (--no-pdf)')
  }

  if (check.findings.length > 0) {
    lines.push(`Предупреждений: ${check.findings.length} — подробности в node tools/gdd-check.mjs`)
  }

  console.log(lines.join('\n'))
  return 0
}

process.exitCode = main()
