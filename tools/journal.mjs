/**
 * Журнал по направлениям из командной строки.
 *
 * Запуск:
 *   node tools/journal.mjs list
 *   node tools/journal.mjs add <направление> --title "заголовок" [--body "подробности"]
 *   node tools/journal.mjs show <направление>
 *
 * Направление — то, как вы называете работу: «бой», «интерфейс», «экономика».
 * Свежее сверху: при чтении нужны последние записи.
 */

import { join, resolve } from 'node:path'

import { appendJournal, listJournals, readJournal } from '../plugin/memory.mjs'

function parseArgs(argv) {
  const out = { command: '', positional: [], target: '', title: '', body: '', date: '' }
  const rest = [...argv]
  out.command = rest.shift() ?? ''
  while (rest.length > 0) {
    const arg = rest.shift()
    if (arg === '--target') out.target = rest.shift() ?? ''
    else if (arg === '--title') out.title = rest.shift() ?? ''
    else if (arg === '--body') out.body = rest.shift() ?? ''
    else if (arg === '--date') out.date = rest.shift() ?? ''
    else out.positional.push(arg)
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve(args.target === '' ? process.cwd() : args.target)
  const dir = join(root, '.agents', 'journal')

  switch (args.command) {
    case 'list': {
      const journals = listJournals(dir)
      if (journals.length === 0) {
        console.log('Журналов нет.')
        return 0
      }
      console.log(`Направлений: ${journals.length}`)
      for (const item of journals) {
        const read = readJournal(dir, item.direction)
        const last = read.entries[0]
        const tail = last === undefined ? 'пусто' : `${last.date} — ${last.title}`
        console.log(`  ${item.direction}: ${read.entries.length} записей, последняя: ${tail}`)
      }
      return 0
    }

    case 'add': {
      const direction = args.positional[0] ?? ''
      if (direction === '') {
        console.error('Нужно направление: add <направление> --title "заголовок"')
        return 2
      }
      if (args.title === '') {
        console.error('Нужен заголовок: --title "что сделано"')
        return 2
      }
      const added = appendJournal(dir, direction, {
        title: args.title,
        body: args.body,
        date: args.date === '' ? undefined : args.date,
      })
      if (!added.ok) {
        console.error(added.reason)
        return 1
      }
      console.log(`Записано в журнал «${direction}»: ${args.title}`)
      return 0
    }

    case 'show': {
      const direction = args.positional[0] ?? ''
      if (direction === '') {
        console.error('Нужно направление: show <направление>')
        return 2
      }
      const read = readJournal(dir, direction)
      if (!read.ok) {
        console.error(read.reason)
        return 1
      }
      if (read.entries.length === 0) {
        console.log(`Журнал «${direction}» пуст.`)
        return 0
      }
      console.log(`Журнал «${direction}»: ${read.entries.length} записей`)
      for (const entry of read.entries) {
        console.log(`\n${entry.date} — ${entry.title}`)
        if (entry.body !== '') console.log(entry.body)
      }
      return 0
    }

    default:
      console.error('Команды: list | add <направление> --title "..." | show <направление>')
      return 2
  }
}

process.exitCode = main()
