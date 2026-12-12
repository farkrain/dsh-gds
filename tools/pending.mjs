/**
 * Отложенные решения из командной строки.
 *
 * Зачем скрипт: таблицу в Markdown модель правит с ошибками — сдвигается
 * колонка, теряется `|`, и файл перестаёт читаться. Скрипт меняет одну
 * запись и перерисовывает таблицу целиком.
 *
 * Запуск:
 *   node tools/pending.mjs list [--target <каталог>]
 *   node tools/pending.mjs add --question "текст" [--options "A / B"] [--depends T-03]
 *   node tools/pending.mjs close В-01 --decision "выбрали A"
 */

import { join, resolve } from 'node:path'

import { addPending, closePending, pendingBrief, readPending } from '../plugin/pending.mjs'

function parseArgs(argv) {
  const out = { command: '', positional: [], target: '', question: '', options: '', depends: '', decision: '' }
  const rest = [...argv]
  out.command = rest.shift() ?? ''
  while (rest.length > 0) {
    const arg = rest.shift()
    if (arg === '--target') out.target = rest.shift() ?? ''
    else if (arg === '--question') out.question = rest.shift() ?? ''
    else if (arg === '--options') out.options = rest.shift() ?? ''
    else if (arg === '--depends') out.depends = rest.shift() ?? ''
    else if (arg === '--decision') out.decision = rest.shift() ?? ''
    else out.positional.push(arg)
  }
  return out
}

function pendingPath(args) {
  const root = resolve(args.target === '' ? process.cwd() : args.target)
  return join(root, 'docs', 'DECISIONS-PENDING.md')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const path = pendingPath(args)

  switch (args.command) {
    case 'list': {
      const read = readPending(path)
      if (!read.ok) {
        console.error(read.reason)
        return 2
      }
      const brief = pendingBrief(read, 50)
      if (brief === '') {
        console.log('Отложенных решений нет.')
        return 0
      }
      console.log(brief)
      if (read.closed.length > 0) console.log(`\nЗакрыто: ${read.closed.length}`)
      return 0
    }

    case 'add': {
      const added = addPending(path, {
        question: args.question,
        options: args.options,
        depends: args.depends,
      })
      if (!added.ok) {
        console.error(added.reason)
        return 1
      }
      console.log(`Отложено: ${added.id} — ${args.question}`)
      console.log('Работа продолжается; ответ понадобится позже.')
      return 0
    }

    case 'close': {
      const id = args.positional[0] ?? ''
      const closed = closePending(path, id, args.decision)
      if (!closed.ok) {
        console.error(closed.reason)
        return 1
      }
      console.log(`Закрыто: ${id}`)
      return 0
    }

    default:
      console.error('Команды: list | add --question "..." | close <ID> --decision "..."')
      return 2
  }
}

process.exitCode = main()
