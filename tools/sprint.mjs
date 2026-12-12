/**
 * Правка плана работ из командной строки.
 *
 * Зачем отдельный скрипт: модель не должна править YAML руками. Одна
 * неверная кавычка ломает файл, и восстановить его можно только из git.
 * Скрипт меняет ровно одно поле, проверяет граф и пишет журнал.
 *
 * Запуск:
 *   node tools/sprint.mjs status <id> [--target <каталог>]
 *   node tools/sprint.mjs ready
 *   node tools/sprint.mjs check
 *   node tools/sprint.mjs block --id B-01 --title "текст" [--blocks T-02,T-03]
 *   node tools/sprint.mjs unblock <id>
 *   node tools/sprint.mjs summary
 */

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  TASK_STATUSES,
  allTasks,
  checkGraph,
  describeTask,
  label,
  readRoadmap,
  readyTasks,
  setTaskStatus,
  sprintSummary,
  writeRoadmap,
} from '../plugin/sprint.mjs'
import { readPending } from '../plugin/pending.mjs'

function parseArgs(argv) {
  const out = { command: '', positional: [], target: '', id: '', title: '', blocks: [] }
  const rest = [...argv]
  out.command = rest.shift() ?? ''
  while (rest.length > 0) {
    const arg = rest.shift()
    if (arg === '--target') {
      out.target = rest.shift() ?? ''
      continue
    }
    if (arg === '--id') {
      out.id = rest.shift() ?? ''
      continue
    }
    if (arg === '--title') {
      out.title = rest.shift() ?? ''
      continue
    }
    if (arg === '--blocks') {
      out.blocks = (rest.shift() ?? '').split(',').map((part) => part.trim()).filter(Boolean)
      continue
    }
    out.positional.push(arg)
  }
  return out
}

function load(args) {
  const root = resolve(args.target === '' ? process.cwd() : args.target)
  const path = join(root, 'production', 'sprint.yaml')
  if (!existsSync(path)) {
    console.error(`Нет плана работ: ${path}`)
    console.error('Разверните структуру: node tools/gds-init.mjs --target <каталог>')
    return null
  }
  const read = readRoadmap(path)
  if (!read.ok) {
    console.error(read.reason)
    return null
  }
  return { root, path, data: read.data }
}

/** Отложенные решения проекта: печатаются рядом со сводкой. */
function printPending(root) {
  const read = readPending(join(root, 'docs', 'DECISIONS-PENDING.md'))
  if (!read.ok || read.awaiting.length === 0) return
  console.log(`\nЖдут решения: ${read.awaiting.length}`)
  for (const item of read.awaiting.slice(0, 5)) {
    const depends = item.depends === '' ? '' : ` — держит: ${item.depends}`
    console.log(`  ${item.id} ${item.question}${depends}`)
  }
  if (read.awaiting.length > 5) console.log(`  … и ещё ${read.awaiting.length - 5}`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const loaded = load(args)
  if (loaded === null) return 2

  const { root, path, data } = loaded

  switch (args.command) {
    case 'summary': {
      const summary = sprintSummary(data)
      console.log(`Эпиков: ${summary.epics}, сторис: ${summary.stories}, задач: ${summary.tasks}`)
      console.log(
        `Готово: ${summary.counts.done} (${summary.done}%), в работе: ${summary.counts.doing}, ` +
          `к работе: ${summary.counts.todo}, блокировано: ${summary.counts.blocked}`,
      )
      if (summary.blockers.length > 0) {
        console.log(`\nБлокеры: ${summary.blockers.length}`)
        for (const blocker of summary.blockers) {
          console.log(`  ${label(blocker.id ?? '—', blocker.title ?? '')}`)
        }
      }
      printPending(root)
      if (summary.next !== null) {
        console.log(`\nСледующая задача: ${describeTask(summary.next)}`)
      }
      return 0
    }

    case 'ready': {
      const ready = readyTasks(data)
      if (ready.length === 0) {
        console.log('Готовых задач нет: все ждут зависимостей или решения по блокеру.')
        return 0
      }
      console.log(`Готово к работе: ${ready.length}`)
      for (const task of ready) {
        console.log(`  ${describeTask(task)}`)
        console.log(`    ${task.epicId} / ${task.storyId}`)
      }
      return 0
    }

    case 'check': {
      const graph = checkGraph(data)
      if (graph.findings.length === 0) {
        console.log(`Задач: ${allTasks(data).length}. Граф зависимостей корректен.`)
        return 0
      }
      for (const item of graph.findings) {
        console.log(`[${item.level === 'error' ? 'ОШИБКА' : 'предупр'}] ${item.where}: ${item.message}`)
      }
      console.log(`\nОшибок: ${graph.errors}, предупреждений: ${graph.warnings}`)
      return graph.ok ? 0 : 1
    }

    case 'status': {
      const taskId = args.positional[0] ?? ''
      const status = args.positional[1] ?? ''
      if (taskId === '' || status === '') {
        console.error(`Нужны задача и статус: status <id> <${TASK_STATUSES.join('|')}>`)
        return 2
      }
      const changed = setTaskStatus(data, taskId, status)
      if (!changed.ok) {
        console.error(changed.reason)
        return 1
      }
      writeRoadmap(path, changed.data)
      console.log(`${taskId}: ${status}`)
      const summary = sprintSummary(changed.data)
      if (summary.next !== null) console.log(`Следующая задача: ${describeTask(summary.next)}`)
      return 0
    }

    case 'block': {
      if (args.id === '' || args.title === '') {
        console.error('Нужны --id и --title: block --id B-01 --title "текст" [--blocks T-02]')
        return 2
      }
      const blockers = Array.isArray(data.blockers) ? data.blockers : []
      if (blockers.some((blocker) => blocker?.id === args.id)) {
        console.error(`Блокер ${args.id} уже есть`)
        return 1
      }
      blockers.push({
        id: args.id,
        title: args.title,
        blocks: args.blocks,
        resolved: false,
        at: new Date().toISOString().slice(0, 10),
      })
      const next = { ...data, blockers }
      const graph = checkGraph(next)
      if (!graph.ok) {
        console.error('Блокер не добавлен: граф сломан')
        for (const item of graph.findings.filter((f) => f.level === 'error')) {
          console.error(`  ${item.where}: ${item.message}`)
        }
        return 1
      }
      writeRoadmap(path, next)
      console.log(`Блокер ${args.id} добавлен${args.blocks.length === 0 ? '' : `, держит: ${args.blocks.join(', ')}`}`)
      return 0
    }

    case 'unblock': {
      const id = args.positional[0] ?? ''
      if (id === '') {
        console.error('Нужен id блокера: unblock B-01')
        return 2
      }
      const blockers = Array.isArray(data.blockers) ? data.blockers : []
      const target = blockers.find((blocker) => blocker?.id === id)
      if (target === undefined) {
        console.error(`Блокер не найден: ${id}`)
        return 1
      }
      target.resolved = true
      target.resolvedAt = new Date().toISOString().slice(0, 10)
      writeRoadmap(path, { ...data, blockers })
      console.log(`Блокер ${id} закрыт`)
      return 0
    }

    default:
      console.error(
        'Команды: summary | ready | check | status <id> <статус> | block --id .. --title .. | unblock <id>',
      )
      return 2
  }
}

process.exitCode = main()
