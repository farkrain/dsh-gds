/**
 * Память проекта из командной строки: сборка `STATE.md`, журнал, план крупных задач.
 *
 * Запуск:
 *   node tools/state.mjs build [--stage "пре-продакшен"] [--note "что в работе"]
 *   node tools/state.mjs show
 *   node tools/journal.mjs add <направление> --title "..." [--body "..."]
 *   node tools/journal.mjs list
 *
 * `STATE.md` не пишется руками: он собирается из плана крупных задач, плана
 * спринта, отложенных решений и журнала. Руками правится один раздел.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { buildState, checkPlanLinks, listJournals, readPlan, writeState } from '../plugin/memory.mjs'
import { readPending } from '../plugin/pending.mjs'
import { readRoadmap } from '../plugin/sprint.mjs'

function parseArgs(argv) {
  const out = { command: '', positional: [], target: '', stage: '', note: '' }
  const rest = [...argv]
  out.command = rest.shift() ?? ''
  while (rest.length > 0) {
    const arg = rest.shift()
    if (arg === '--target') out.target = rest.shift() ?? ''
    else if (arg === '--stage') out.stage = rest.shift() ?? ''
    else if (arg === '--note') out.note = rest.shift() ?? ''
    else out.positional.push(arg)
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve(args.target === '' ? process.cwd() : args.target)

  const planPath = join(root, 'docs', 'PLAN.md')
  const sprintPath = join(root, 'production', 'sprint.yaml')
  const pendingPath = join(root, 'docs', 'DECISIONS-PENDING.md')
  const journalDir = join(root, '.agents', 'journal')
  const statePath = join(root, 'STATE.md')

  const plan = readPlan(planPath)
  const sprint = readRoadmap(sprintPath)
  const pending = readPending(pendingPath)
  const journals = listJournals(journalDir)

  switch (args.command) {
    case 'build': {
      if (!sprint.ok) {
        console.error(`План спринта не прочитан: ${sprint.reason}`)
        console.error('Соберите STATE.md после того, как план появится.')
        return 1
      }

      const links = checkPlanLinks(plan, sprint.data)
      const text = buildState({
        plan: plan.items.length === 0 ? { items: [] } : plan,
        sprint: sprint.data,
        pending,
        journals,
        stage: args.stage,
        note: args.note,
      })
      writeState(statePath, text)

      console.log(`STATE.md собран: ${text.length} символов`)
      if (text.length > 4000) console.log('Внимание: больше бюджета в 4000 символов.')
      if (links.findings.length > 0) {
        console.log('')
        for (const item of links.findings) {
          const mark = item.level === 'error' ? 'ОШИБКА' : 'предупр'
          console.log(`[${mark}] ${item.where}: ${item.message}`)
        }
      }
      return links.ok ? 0 : 1
    }

    case 'show': {
      if (!existsSync(statePath)) {
        console.error(`Нет файла: ${statePath}`)
        return 1
      }
      console.log(readFileSync(statePath, 'utf8'))
      return 0
    }

    case 'plan': {
      if (plan.items.length === 0) {
        console.log('Крупных задач нет. Добавьте их в docs/PLAN.md.')
        return 0
      }
      console.log(`Крупных задач: ${plan.items.length}`)
      for (const item of plan.items) console.log(`  [${item.status}] ${item.id} ${item.title}`)
      return 0
    }

    default:
      console.error('Команды: build | show | plan')
      console.error('  build [--stage "..."] [--note "..."] — собрать STATE.md')
      return 2
  }
}

process.exitCode = main()
