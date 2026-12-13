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
 *   node tools/gds-init.mjs --target <каталог> [--from <каталог-источник>] [--check]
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
  migrateProject,
  planMigrate,
  planSkeleton,
} from '../plugin/commands.mjs'
import { describeScan, proposeDocuments, scanProject } from '../plugin/scan.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { target: '', from: '', check: false, quiet: false, scan: false, migrate: false }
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
    if (arg === '--scan' || arg === '-Scan') {
      out.scan = true
      continue
    }
    if (arg === '--migrate' || arg === '-Migrate') {
      out.migrate = true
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
    console.error('Не указан каталог: node tools/gds-init.mjs --target <каталог> [--from <источник>] [--check]')
    return 2
  }

  const target = resolve(args.target)
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    console.error(`Каталог не найден: ${target}`)
    return 2
  }

  // Ветка сканирования: только отчёт, ничего не пишется. Нужна до импорта,
  // чтобы человек видел, что копирует (ТЗ §13.2 шаги 2–3).
  if (args.scan) {
    const scan = scanProject(args.from !== '' ? resolve(args.from) : target)
    console.log(`Сканирование: ${scan.root}`)
    console.log('')
    console.log(describeScan(scan))
    const proposal = proposeDocuments(scan)
    if (proposal.existing.length > 0) {
      console.log('')
      console.log('Прочитать перед правками:')
      for (const file of proposal.existing.slice(0, 10)) console.log(`  ${file}`)
    }
    if (proposal.proposals.length > 0) {
      console.log('')
      console.log('Чего не хватает (на утверждение, ничего не создано):')
      for (const item of proposal.proposals) {
        console.log(`  ${item.file} — ${item.why}`)
      }
    }
    return 0
  }

  // Ветка импорта: копируем чужой проект слиянием, существующее не трогаем.
  if (args.from !== '') {
    const from = resolve(args.from)
    if (!existsSync(from) || !statSync(from).isDirectory()) {
      console.error(`Каталог-источник не найден: ${from}`)
      return 2
    }

    // Сначала отчёт о том, что импортируется: после копирования человек
    // уже не отличит своё от принесённого.
    const scan = scanProject(from)
    console.log(`Сканирование источника ${from}:`)
    console.log(describeScan(scan))
    console.log('')

    const result = importProject(from, target)
    console.log(`Импорт из ${from} в ${target}`)
    console.log(`Скопировано файлов: ${result.copied.length}`)
    console.log(`Оставлено без изменений (уже были): ${result.kept.length}`)
    if (result.truncated) console.log('Внимание: достигнут предел файлов, импорт неполный')
    if (args.quiet !== true) {
      for (const file of result.copied.slice(0, 30)) console.log(`  + ${file}`)
      if (result.copied.length > 30) console.log(`  … и ещё ${result.copied.length - 30}`)
    }

    if (result.scripts.length > 0) {
      console.log('')
      console.log(`Скрипты из tools/ источника: ${result.scripts.length}`)
      for (const file of result.scripts.slice(0, 10)) console.log(`  ! ${file}`)
      if (result.scripts.length > 10) console.log(`  … и ещё ${result.scripts.length - 10}`)
      console.log('Это скрипты прежнего каркаса. Плагин на них не опирается:')
      console.log('свои инструменты он берёт из своего каталога. Решите, нужны ли они.')
    }

    const proposal = proposeDocuments(scan)
    if (proposal.proposals.length > 0) {
      console.log('')
      console.log('Чего не хватает (на утверждение, ничего не создано):')
      for (const item of proposal.proposals) console.log(`  ${item.file} — ${item.why}`)
      console.log('')
      console.log('Создать: node tools/gds-init.mjs --target <каталог>')
    }
    return 0
  }

  // Ветка переезда: служебные каталоги другого инструмента уходят в архив.
  //
  // Это стадии 4–6 замены DSGS из ТЗ, но применённые к **новой** папке.
  // Рабочая папка проекта остаётся как есть: она — точка возврата, её не
  // трогают. Инструмент нужен там, куда проект скопировали.
  if (args.migrate) {
    const plan = planMigrate(target)
    console.log(`Переезд каталога: ${target}`)
    if (plan.present.length === 0 && !plan.rewriteAgents) {
      console.log('Служебных каталогов другого инструмента нет — переезд не нужен.')
      return 0
    }
    if (plan.present.length > 0) {
      console.log(`Уйдёт в архив (${plan.archive}):`)
      for (const name of plan.present) console.log(`  → ${name}`)
    }
    if (plan.rewriteAgents) {
      console.log('AGENTS.md: прежняя инструкция уйдёт в архив, на её месте — карта проекта')
    }
    if (args.check) {
      console.log('')
      console.log('Это --check: ничего не перенесено и не записано.')
      return 0
    }

    const done = migrateProject(target, join(ROOT, 'templates'))
    console.log('')
    console.log(`Перенесено в ${done.archive}:`)
    for (const line of done.moved) console.log(`  → ${line}`)
    if (done.created.length > 0) {
      console.log('Создано:')
      for (const line of done.created) console.log(`  + ${line}`)
    }
    console.log('')
    console.log('Дальше: заполните AGENTS.md — он сейчас шаблон.')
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
