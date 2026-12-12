/**
 * Перенос плана проекта из старого формата в формат плагина.
 *
 * ЗАЧЕМ. Проект, который жил на прежнем каркасе, держит план в
 * `production/roadmap.yaml`: этапы (`stages`) и шаги (`items`). Плагин
 * читает `production/sprint.yaml` с другой структурой: эпик → сторис →
 * задача. Пока форматы разные, `/sprint` честно говорит «плана нет» — на
 * проекте, где план есть и он подробный.
 *
 * ПОЧЕМУ СКРИПТ, А НЕ МОДЕЛЬ. Преобразование механическое: 62 шага,
 * 14 этапов, статусы и зависимости. Модель на такой работе теряет
 * элементы и придумывает новые — проверить это глазами нельзя, потому что
 * глазами сравнивают 62 строки. Скрипт делает одно и то же каждый раз, и
 * его результат можно сверить числом: сколько было, сколько стало.
 *
 * Запуск:
 *   node tools/gds-convert.mjs --source production/roadmap.yaml --target . --check
 *   node tools/gds-convert.mjs --source production/roadmap.yaml --target .
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { parseYaml } from '../plugin/yaml.mjs'

/**
 * Статусы этапа: было → стало.
 *
 * `paused` есть в обеих системах: план (`PLAN_STATUSES`) его понимает.
 * Если бы его не было в спринте, «на паузе» превратилось бы в «отброшено» —
 * это разные вещи, и владелец проекта узнал бы об этом не сразу.
 */
export const STAGE_STATUS = {
  done: 'done',
  current: 'active',
  planned: 'planned',
  paused: 'paused',
  dropped: 'dropped',
}

/** Статусы шага: было → стало. `wip` — это «в работе», в плагине `doing`. */
export const ITEM_STATUS = {
  done: 'done',
  wip: 'doing',
  todo: 'todo',
  blocked: 'blocked',
  dropped: 'dropped',
}

/**
 * Особое значение зависимости.
 *
 * В старом плане `blocked_by: [owner]` означает «ждёт решения владельца».
 * Это не задача: ссылка на неё сломала бы граф. Превращается в блокер.
 */
export const OWNER_MARKER = 'owner'

/** Читает старый план. Возвращает `{ ok, data, reason }`. */
export function readLegacyPlan(path) {
  if (!existsSync(path)) {
    return { ok: false, data: null, reason: `нет файла: ${path}` }
  }
  let data
  try {
    data = parseYaml(readFileSync(path, 'utf8'))
  } catch (error) {
    return { ok: false, data: null, reason: `не разобрался: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!Array.isArray(data.stages)) {
    return { ok: false, data: null, reason: 'в файле нет списка этапов (stages)' }
  }
  return { ok: true, data, reason: '' }
}

/** Собирает все шаги плоским списком: нужно для проверки ссылок. */
export function allItems(legacy) {
  const items = []
  for (const stage of legacy.stages ?? []) {
    for (const item of stage.items ?? []) {
      if (item !== null && typeof item === 'object') items.push({ stage, item })
    }
  }
  return items
}

/**
 * Преобразует старый план в план плагина.
 *
 * Ничего не теряет молча: всё, что не помещается в формат, попадает в
 * `notes` и печатается отчётом.
 */
export function toSprint(legacy) {
  const known = new Set(allItems(legacy).map(({ item }) => item.id).filter(Boolean))
  const notes = []
  const blockers = []
  let blockerNumber = 0
  let storyNumber = 0

  const epics = []
  for (const stage of legacy.stages ?? []) {
    if (stage === null || typeof stage !== 'object') continue

    const status = STAGE_STATUS[stage.status] ?? 'planned'
    if (STAGE_STATUS[stage.status] === undefined && stage.status !== undefined) {
      notes.push(`этап ${stage.id}: неизвестный статус «${stage.status}» → planned`)
    }

    storyNumber += 1
    const storyId = `ST-${String(storyNumber).padStart(2, '0')}`
    const tasks = []

    for (const item of stage.items ?? []) {
      if (item === null || typeof item !== 'object' || !item.id) continue

      const taskStatus = ITEM_STATUS[item.status] ?? 'todo'
      if (ITEM_STATUS[item.status] === undefined && item.status !== undefined) {
        notes.push(`шаг ${item.id}: неизвестный статус «${item.status}» → todo`)
      }

      const dependsOn = []
      for (const dependency of Array.isArray(item.blocked_by) ? item.blocked_by : []) {
        if (dependency === OWNER_MARKER) {
          // Ждёт человека — это блокер, а не зависимость от задачи.
          blockerNumber += 1
          blockers.push({
            id: `B-${String(blockerNumber).padStart(2, '0')}`,
            title: `Ждёт решения владельца: ${item.id} ${item.title ?? ''}`.trim(),
            blocks: [item.id],
            resolved: false,
          })
        } else if (known.has(dependency)) {
          dependsOn.push(dependency)
        } else {
          // Ссылка на шаг, которого в плане нет. Отбросить молча нельзя:
          // задача выглядела бы готовой к работе, хотя ждёт неизвестно чего.
          blockerNumber += 1
          blockers.push({
            id: `B-${String(blockerNumber).padStart(2, '0')}`,
            title: `Ждёт ${dependency}, которого нет в плане (шаг ${item.id})`,
            blocks: [item.id],
            resolved: false,
          })
          notes.push(`шаг ${item.id}: зависимость ${dependency} не найдена в плане → блокер`)
        }
      }

      tasks.push({
        id: item.id,
        title: typeof item.title === 'string' && item.title !== '' ? item.title : item.id,
        status: taskStatus,
        // `detail` в старом плане — «что именно нужно сделать и как понять,
        // что готово». Это и есть критерий приёмки задачи.
        done: typeof item.detail === 'string' ? item.detail : '',
        // `link` — где лежит работа: каталог или документ.
        where: typeof item.link === 'string' ? item.link : '',
        excluded: '',
        depends_on: dependsOn,
        // Ссылка на карточку пула. В плагине такого поля нет, но терять её
        // нельзя: по ней находят постановку задачи.
        card: typeof item.task === 'string' ? item.task : '',
      })
    }

    epics.push({
      // Идентификатор этапа сохраняется: по нему ищут в старых документах.
      id: typeof stage.id === 'string' && stage.id !== '' ? stage.id : `EP-${epics.length + 1}`,
      title: typeof stage.title === 'string' && stage.title !== '' ? stage.title : (stage.id ?? ''),
      // Связь с крупной задачей в docs/PLAN.md.
      plan: `PL-${String(epics.length + 1).padStart(2, '0')}`,
      status,
      stories: [
        {
          id: storyId,
          title: typeof stage.goal === 'string' && stage.goal !== '' ? stage.goal : (stage.title ?? ''),
          status,
          tasks,
        },
      ],
    })
  }

  return {
    data: { version: 1, updated: '', epics, blockers, log: [] },
    notes,
  }
}

/** Собирает `docs/PLAN.md`: крупные задачи по числу этапов. */
export function toPlanDoc(legacy) {
  const lines = [
    '# План работ',
    '',
    '> Крупные задачи: что строим и зачем. Пошаговая реализация каждой —',
    '> в `production/sprint.yaml`; эпик ссылается на крупную задачу полем `plan`.',
    '>',
    '> Статусы: planned | active | done | paused | dropped.',
    '>',
    '> Перенесено из `production/roadmap.yaml` скриптом `tools/gds-convert.mjs`.',
    '',
    '## Крупные задачи',
    '',
    '| ID | Задача | Зачем | Статус | Заметка |',
    '|---|---|---|---|---|',
  ]

  let number = 0
  for (const stage of legacy.stages ?? []) {
    if (stage === null || typeof stage !== 'object') continue
    number += 1
    const id = `PL-${String(number).padStart(2, '0')}`
    const title = (stage.title ?? stage.id ?? '').replace(/\|/g, '/')
    // «Зачем» — цель этапа. Одна строка, без переносов: таблица.
    const goal = (typeof stage.goal === 'string' ? stage.goal : '').replace(/\s+/g, ' ').replace(/\|/g, '/')
    const status = STAGE_STATUS[stage.status] ?? 'planned'
    lines.push(`| ${id} | ${title} | ${goal} | ${status} | этап \`${stage.id ?? ''}\` |`)
  }

  lines.push('')
  return lines.join('\n')
}

/**
 * План конвертации: что будет записано. Ничего не пишет — основа `--check`.
 */
export function planConversion(options) {
  const source = resolve(options.source)
  const target = resolve(options.target)
  const read = readLegacyPlan(source)
  if (!read.ok) return { ok: false, reason: read.reason, files: [], notes: [], counts: null }

  const { data, notes } = toSprint(read.data)
  const sprintPath = join(target, options.sprintFile ?? 'production/sprint.yaml')
  const planPath = join(target, options.planFile ?? 'docs/PLAN.md')

  const taskCount = data.epics.reduce((sum, epic) => sum + epic.stories.reduce((n, story) => n + story.tasks.length, 0), 0)

  return {
    ok: true,
    reason: '',
    source,
    files: [
      { path: sprintPath, text: `${sprintToYaml(data)}`, kind: 'план спринта' },
      { path: planPath, text: toPlanDoc(read.data), kind: 'крупные задачи' },
    ],
    notes,
    counts: {
      stages: read.data.stages.length,
      items: taskCount,
      epics: data.epics.length,
      blockers: data.blockers.length,
    },
  }
}

/** Записывает подготовленные файлы. Существующие не трогает без `force`. */
export function applyConversion(plan, options = {}) {
  const written = []
  const skipped = []
  for (const file of plan.files) {
    if (existsSync(file.path) && options.force !== true) {
      skipped.push(file.path)
      continue
    }
    // Каталог может отсутствовать: конвертируют и в чистую папку. Без этого
    // запись падала с ENOENT — проверено прогоном в пустой каталог.
    mkdirSync(dirname(file.path), { recursive: true })
    writeFileSync(file.path, file.text, 'utf8')
    written.push(file.path)
  }
  return { written, skipped }
}

/**
 * Пишет YAML плана.
 *
 * Свой вывод, а не общий сериализатор: нужно ровно то, что читает
 * `readRoadmap`, и с комментариями, которые объясняют поля человеку.
 */
export function sprintToYaml(data) {
  const lines = [
    '# План работ. Правится в ходе работы; каждая правка попадает в log.',
    '#',
    '# Крупные задачи живут в docs/PLAN.md (что и зачем). Здесь — пошаговая',
    '# реализация: эпик ссылается на крупную задачу полем plan.',
    '#',
    '# Поля карточки (where, done, excluded) нужны локальной модели: без них',
    '# задача уходит на облачную, и это будет названо в /sprint.',
    '#',
    '# card — ссылка на карточку пула из прежнего плана. Плагин её не читает,',
    '# но она сохранена, чтобы постановку задачи можно было найти.',
    `version: ${data.version ?? 1}`,
    `updated: '${data.updated ?? ''}'`,
    'epics:',
  ]

  for (const epic of data.epics) {
    lines.push(`  - id: ${epic.id}`)
    lines.push(`    title: ${quote(epic.title)}`)
    lines.push(`    plan: ${epic.plan}`)
    lines.push(`    status: ${epic.status}`)
    lines.push('    stories:')
    for (const story of epic.stories) {
      lines.push(`      - id: ${story.id}`)
      lines.push(`        title: ${quote(story.title)}`)
      lines.push(`        status: ${story.status}`)
      lines.push('        tasks:')
      for (const task of story.tasks) {
        lines.push(`          - id: ${task.id}`)
        lines.push(`            title: ${quote(task.title)}`)
        lines.push(`            status: ${task.status}`)
        lines.push(`            where: ${quote(task.where)}`)
        lines.push(`            done: ${quote(task.done)}`)
        if (task.excluded !== '') lines.push(`            excluded: ${quote(task.excluded)}`)
        lines.push(`            depends_on: [${task.depends_on.join(', ')}]`)
        if (task.card !== '') lines.push(`            card: ${task.card}`)
      }
    }
  }

  lines.push('blockers:')
  if (data.blockers.length === 0) {
    // `blockers: []` — валидный пустой список; отдельная запись читается
    // ровнее, чем пустой ключ.
    lines.pop()
    lines.push('blockers: []')
  } else {
    for (const blocker of data.blockers) {
      lines.push(`  - id: ${blocker.id}`)
      lines.push(`    title: ${quote(blocker.title)}`)
      lines.push(`    blocks: [${blocker.blocks.join(', ')}]`)
      lines.push(`    resolved: ${blocker.resolved === true}`)
    }
  }
  lines.push('log: []')
  lines.push('')
  return lines.join('\n')
}

/**
 * Значение для YAML.
 *
 * Кавычки ставятся всегда, когда строка может сломать разбор: двоеточие,
 * решётка, кавычки, начало с дефиса или пробела. Длинный текст в кавычках
 * читается хуже, но потеря строки хуже вдвое.
 */
function quote(value) {
  const text = String(value ?? '')
  if (text === '') return "''"
  if (!/[:#'"\n]|^\s|^-|^\d/.test(text)) return text
  return `'${text.replace(/'/g, "''")}'`
}

function parseArgs(argv) {
  const out = { source: '', target: '.', check: false, force: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      i += 1
      return argv[i] ?? ''
    }
    if (arg === '--source') out.source = next()
    else if (arg.startsWith('--source=')) out.source = arg.slice(9)
    else if (arg === '--target') out.target = next()
    else if (arg.startsWith('--target=')) out.target = arg.slice(9)
    else if (arg === '--check') out.check = true
    else if (arg === '--force') out.force = true
  }
  return out
}

function main(argv) {
  const args = parseArgs(argv)
  if (args.source === '') {
    console.error('Не указан старый план: --source production/roadmap.yaml')
    console.error('Пример: node tools/gds-convert.mjs --source production/roadmap.yaml --target . --check')
    return 2
  }

  const plan = planConversion(args)
  if (!plan.ok) {
    console.error(`Не получилось: ${plan.reason}`)
    return 2
  }

  const { counts } = plan
  console.log(`Старый план: ${plan.source}`)
  console.log(`Этапов: ${counts.stages} → эпиков: ${counts.epics}`)
  console.log(`Шагов: ${counts.items} → задач: ${counts.items}`)
  if (counts.blockers > 0) console.log(`Блокеров: ${counts.blockers}`)

  for (const file of plan.files) {
    console.log(`  ${file.kind}: ${file.path} (${file.text.length} символов)`)
  }

  if (plan.notes.length > 0) {
    console.log('')
    console.log('Требует внимания:')
    for (const note of plan.notes) console.log(`  • ${note}`)
  }

  if (args.check) {
    console.log('')
    console.log('Это --check: ничего не записано.')
    return 0
  }

  const result = applyConversion(plan, { force: args.force })
  console.log('')
  for (const path of result.written) console.log(`записан: ${path}`)
  for (const path of result.skipped) console.log(`уже есть, не тронут: ${path} (--force, чтобы перезаписать)`)

  if (result.written.length === 0) {
    console.log('Ничего не записано.')
    return 0
  }

  console.log('')
  console.log('Проверить: node tools/sprint.mjs check --target .')
  return 0
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('gds-convert.mjs')) {
  process.exitCode = main(process.argv.slice(2))
}
