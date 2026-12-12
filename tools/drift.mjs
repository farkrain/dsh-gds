/**
 * Контроль расхождений из командной строки.
 *
 * Запуск:
 *   node tools/drift.mjs [--target <каталог>] [--strict]
 *
 * Четыре типа: план ↔ спринт, спринт ↔ STATE, индекс ↔ фрагменты,
 * статус ↔ доказательство. Подробности — в plugin/drift.mjs.
 *
 * Коды возврата: 0 — чисто, 1 — есть ошибки, 2 — нечего проверять.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { listFragments } from '../plugin/docs.mjs'
import { checkDrift, driftReport, readAllJournals, readIndexText } from '../plugin/drift.mjs'
import { parseJournal, readPlan } from '../plugin/memory.mjs'
import { readPending } from '../plugin/pending.mjs'
import { readRoadmap } from '../plugin/sprint.mjs'

function parseArgs(argv) {
  const out = { target: '', strict: false, json: false }
  const rest = [...argv]
  while (rest.length > 0) {
    const arg = rest.shift()
    if (arg === '--target') out.target = rest.shift() ?? ''
    else if (arg === '--strict') out.strict = true
    else if (arg === '--json') out.json = true
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const root = resolve(args.target === '' ? process.cwd() : args.target)

  const sprintPath = join(root, 'production', 'sprint.yaml')
  const planPath = join(root, 'docs', 'PLAN.md')
  const statePath = join(root, 'STATE.md')
  const docsRoot = join(root, 'design', 'gdd')
  const journalDir = join(root, '.agents', 'journal')

  const sprint = readRoadmap(sprintPath)
  if (!sprint.ok) {
    console.error(`План спринта не прочитан: ${sprint.reason}`)
    console.error('Проверять расхождения нечего: плана нет.')
    return 2
  }

  const plan = readPlan(planPath)
  const stateText = existsSync(statePath) ? readFileSync(statePath, 'utf8') : ''
  const indexText = readIndexText(docsRoot)
  const journals = readAllJournals(journalDir, parseJournal)

  // Содержимое фрагментов нужно для проверки «документ ↔ код»: без него
  // видно только состав индекса, но не то, на что он ссылается.
  const docFragments = []
  for (const file of listFragments(docsRoot)) {
    try {
      docFragments.push({ file, text: readFileSync(join(docsRoot, file), 'utf8') })
    } catch {
      /* фрагмент не прочитан — о нём скажет проверка индекса */
    }
  }

  const result = checkDrift({
    plan,
    sprint: sprint.data,
    stateText,
    docsRoot,
    indexText: indexText ?? '',
    listFragments: () => listFragments(docsRoot),
    projectRoot: root,
    docFragments,
    journalEntries: journals.entries,
    journalAvailable: journals.ok,
  })

  if (args.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(driftReport(result))
    if (!plan.ok) console.log(`\nПлан крупных задач не прочитан: ${plan.reason}`)
    const pending = readPending(join(root, 'docs', 'DECISIONS-PENDING.md'))
    if (pending.ok && pending.awaiting.length > 0) {
      console.log(`\nЖдут решения: ${pending.awaiting.length} — см. docs/DECISIONS-PENDING.md`)
    }
  }

  if (result.ok) return 0
  return 1
}

process.exitCode = main()
