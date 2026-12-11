/**
 * Проверка расхождений в документации.
 *
 * Запуск:
 *   node tools/gdd-check.mjs [--target <каталог>] [--strict]
 *
 *   --target  корень проекта (по умолчанию текущий каталог)
 *   --strict  считать предупреждения ошибками (код возврата 1)
 *
 * Что проверяется (ТЗ §14.5): битые ссылки, дубли ID, расхождения
 * фрагмент ↔ индекс, frontmatter, граф зависимостей и циклы в нём.
 * Код возврата: 0 — ошибок нет, 1 — есть, 2 — нечего проверять.
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { checkDocs, listFragments } from '../plugin/docs.mjs'

function parseArgs(argv) {
  const out = { target: '', strict: false }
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
    if (arg === '--strict' || arg === '-Strict') out.strict = true
  }
  return out
}

const ICON = { error: 'ОШИБКА', warning: 'предупр' }

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve(args.target === '' ? process.cwd() : args.target)
  const docsRoot = join(root, 'design', 'gdd')

  if (!existsSync(docsRoot)) {
    console.error(`Нет каталога документации: ${docsRoot}`)
    return 2
  }

  const result = checkDocs(docsRoot)

  if (!result.ok && result.findings.length === 1 && result.findings[0].code === 'no-index') {
    console.error(`Нет индекса: ${join(docsRoot, 'INDEX.md')}`)
    console.error('Индекс — роутер документации, без него сборка невозможна.')
    return 2
  }

  console.log(`Каталог: ${docsRoot}`)
  console.log(`Фрагментов в индексе: ${result.stats.indexed ?? 0}`)
  console.log(`Фрагментов на диске: ${result.stats.onDisk ?? 0}`)
  console.log(`Уникальных ID: ${result.stats.ids ?? 0}`)
  console.log('')

  if (result.findings.length === 0) {
    console.log('Расхождений не найдено.')
    return 0
  }

  // Сначала ошибки: они мешают сборке.
  const order = { error: 0, warning: 1 }
  const sorted = [...result.findings].sort((a, b) => order[a.level] - order[b.level])
  for (const item of sorted) {
    console.log(`[${ICON[item.level]}] ${item.where}: ${item.message}`)
  }

  console.log('')
  console.log(`Ошибок: ${result.stats.errors}, предупреждений: ${result.stats.warnings}`)

  if (!result.ok) return 1
  return args.strict ? 1 : 0
}

process.exitCode = main()

export { listFragments }
