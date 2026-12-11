/**
 * Инициализация структуры проекта. Детерминированная часть команды `/init`.
 *
 * Зачем отдельный скрипт, а не host-команда: команда выполняется в процессе
 * хоста и не создаёт сообщения модели, поэтому в пустой сессии её карточка не
 * отображается — пользователь видит приветствие и тишину. Скилл же запускает
 * обычный ход модели, и ответ виден всегда. Так же устроен dsgs-init.
 *
 * Скрипт ничего не решает сам: он делает ровно то, что просят аргументами,
 * печатает отчёт и завершается с кодом 0 или 1.
 *
 * Запуск:
 *   node tools/era-init.mjs --target <каталог> [--from <каталог-источник>] [--check]
 *
 *   --target  куда разворачивать (обязателен)
 *   --from    импорт из другого каталога слиянием, без перезаписи
 *   --check   показать, что будет создано, ничего не записывая
 */

import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildSkeleton,
  detectKind,
  detectProject,
  importProject,
  planSkeleton,
} from '../plugin/commands.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { target: '', from: '', check: false, quiet: false }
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
    if (arg === '--from' || arg === '-From') {
      out.from = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg.startsWith('--from=')) {
      out.from = arg.slice('--from='.length)
      continue
    }
    if (arg === '--check' || arg === '-Check') {
      out.check = true
      continue
    }
    if (arg === '--quiet' || arg === '-Quiet' || arg === '-q') {
      out.quiet = true
    }
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.target === '') {
    console.error('Не указан каталог: node tools/era-init.mjs --target <каталог> [--from <источник>] [--check]')
    return 2
  }

  const target = resolve(args.target)
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    console.error(`Каталог не найден: ${target}`)
    return 2
  }

  // Ветка импорта: копируем чужой проект слиянием, существующее не трогаем.
  if (args.from !== '') {
    const from = resolve(args.from)
    if (!existsSync(from) || !statSync(from).isDirectory()) {
      console.error(`Каталог-источник не найден: ${from}`)
      return 2
    }
    const result = importProject(from, target)
    console.log(`Импорт из ${from} в ${target}`)
    console.log(`Скопировано файлов: ${result.copied.length}`)
    console.log(`Оставлено без изменений (уже были): ${result.kept.length}`)
    if (result.truncated) console.log('Внимание: достигнут предел файлов, импорт неполный')
    for (const file of result.copied.slice(0, 30)) console.log(`  + ${file}`)
    if (result.copied.length > 30) console.log(`  … и ещё ${result.copied.length - 30}`)
    return 0
  }

  const markers = detectProject(target)
  const kind = detectKind(target)

  // Проверка идёт по плану, а не по результату записи: иначе `--check`
  // сам создавал бы файлы, что и случилось в первой версии.
  if (args.check) {
    const plan = planSkeleton(target)
    console.log(`Проверка без записи. Каталог: ${target}`)
    console.log(markers.length === 0 ? 'Признаков проекта нет.' : `Найдено: ${markers.join(', ')}`)
    console.log(`Будет создано: ${plan.create.length}`)
    for (const file of plan.create) console.log(`  + ${file}`)
    console.log(`Уже есть, не тронется: ${plan.skip.length}`)
    for (const file of plan.skip) console.log(`  = ${file}`)
    return 0
  }

  const { created, skipped } = buildSkeleton(target, join(ROOT, 'templates'))

  // --quiet: только итог, без списков. Нужен, когда скрипт вызывает скилл
  // и модель сама пересказывает результат.
  if (args.quiet) {
    console.log(`Каталог: ${target}`)
    console.log(`Создано: ${created.length}, уже было: ${skipped.length}`)
    return 0
  }

  console.log(
    markers.length === 0
      ? `Пустая папка: создаю скелет в ${target}`
      : `Найден проект${kind === null ? '' : ` (${kind})`}: ${markers.join(', ')}`,
  )
  console.log('')
  console.log(`Создано: ${created.length}`)
  for (const file of created) console.log(`  + ${file}`)
  if (skipped.length > 0) {
    console.log(`Уже было, не тронуто: ${skipped.length}`)
    for (const file of skipped) console.log(`  = ${file}`)
  }
  console.log('')
  console.log('Дальше: заполните docs/SPEC.md и design/gdd/INDEX.md.')
  return 0
}

process.exitCode = main()
