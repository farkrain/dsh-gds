/**
 * Спринт: живой список работ, граф зависимостей, блокеры.
 *
 * Устройство из ТЗ §12.1: иерархия **эпик → сторис → задача**. Список живой —
 * правится в ходе работы, каждая правка фиксируется в журнале изменений файла.
 *
 * Источник истины — `production/sprint.yaml`. Формат выбран в ТЗ, парсер свой
 * (см. yaml.mjs): связанный бандл не видит `yaml` из node_modules.
 *
 * Блокер по определению из ТЗ §11.2 — задача, которая **препятствует следующим
 * шагам** и решение по которой **переписывает то, что идёт после неё**. Всё
 * остальное откладывается, а не блокирует.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { parseYaml, stringifyYaml } from './yaml.mjs'

/** Допустимые статусы задачи. */
export const TASK_STATUSES = ['todo', 'doing', 'done', 'blocked', 'dropped']

/**
 * Допустимые статусы эпика и сторис.
 *
 * `paused` здесь обязателен: его понимает план крупных задач
 * (`PLAN_STATUSES` в `memory.mjs`). Пока списки расходились, этап «на паузе»
 * при переносе из старого плана превращался в «отброшено» — это разные
 * вещи, и владелец проекта узнал бы об этом не сразу.
 */
export const GROUP_STATUSES = ['planned', 'active', 'done', 'paused', 'dropped']

/** Свежий документ: пустой план с подсказками. */
export const EMPTY_ROADMAP = {
  version: 1,
  updated: '',
  epics: [],
  blockers: [],
  log: [],
}

/** Читает план работ. Возвращает `{ ok, data, reason }`. */
export function readRoadmap(path) {
  if (!existsSync(path)) {
    return { ok: false, reason: `нет файла плана: ${path}`, data: null }
  }
  try {
    const parsed = parseYaml(readFileSync(path, 'utf8'))
    if (parsed === null) return { ok: true, data: structuredClone(EMPTY_ROADMAP) }
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'план работ должен быть словарём', data: null }
    }

    // Чужой формат надо назвать, а не прочитать как пустой план. Иначе
    // `/sprint` бодро доложит «задач: 0» на файле, где их сотни, — и это
    // худший вид ошибки: не сбой, а уверенный неверный ответ.
    const foreign = detectForeignFormat(parsed)
    if (foreign !== null) {
      return {
        ok: false,
        reason:
          `файл есть, но формат не наш: ${path}\n` +
          `Найдено: ${foreign}.\n` +
          'Плагин ждёт эпики → сторис → задачи (ключ epics). ' +
          'Чужой файл не читается и не меняется.',
        data: null,
      }
    }

    return { ok: true, data: normalizeRoadmap(parsed) }
  } catch (error) {
    return {
      ok: false,
      reason: `план не разобран: ${error instanceof Error ? error.message : String(error)}`,
      data: null,
    }
  }
}

/**
 * Узнаёт формат другого инструмента. Возвращает описание или `null`.
 *
 * `stages`/`items` — формат дорожной карты проекта (`tools/render-roadmap.mjs`),
 * `epics`/`stories` — наш. Совпадение путей при разных форматах — причина
 * сказать прямо, а не догадываться.
 */
export function detectForeignFormat(parsed) {
  const keys = Object.keys(parsed)
  if (keys.includes('epics')) return null
  if (keys.includes('stages')) {
    const stages = Array.isArray(parsed.stages) ? parsed.stages.length : 0
    const items = Array.isArray(parsed.stages)
      ? parsed.stages.reduce((sum, stage) => sum + (Array.isArray(stage?.items) ? stage.items.length : 0), 0)
      : 0
    return `дорожная карта этапами: stages (${stages}), items (${items})`
  }
  if (keys.length === 0) return null
  return `незнакомые ключи: ${keys.slice(0, 6).join(', ')}`
}

/** Приводит план к предсказуемому виду: массивы на месте, статусы корректны. */
export function normalizeRoadmap(raw) {
  const data = {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updated: typeof raw.updated === 'string' ? raw.updated : '',
    epics: Array.isArray(raw.epics) ? raw.epics : [],
    blockers: Array.isArray(raw.blockers) ? raw.blockers : [],
    log: Array.isArray(raw.log) ? raw.log : [],
  }

  for (const epic of data.epics) {
    if (typeof epic !== 'object' || epic === null) continue
    epic.id = typeof epic.id === 'string' ? epic.id : ''
    epic.title = typeof epic.title === 'string' ? epic.title : ''
    // Ссылка на крупную задачу в docs/PLAN.md. Необязательна: план может
    // существовать до того, как крупные задачи разложены по эпикам.
    epic.plan = typeof epic.plan === 'string' ? epic.plan : ''
    epic.status = GROUP_STATUSES.includes(epic.status) ? epic.status : 'planned'
    epic.stories = Array.isArray(epic.stories) ? epic.stories : []

    for (const story of epic.stories) {
      if (typeof story !== 'object' || story === null) continue
      story.id = typeof story.id === 'string' ? story.id : ''
      story.title = typeof story.title === 'string' ? story.title : ''
      story.status = GROUP_STATUSES.includes(story.status) ? story.status : 'planned'
      story.tasks = Array.isArray(story.tasks) ? story.tasks : []

      for (const task of story.tasks) {
        if (typeof task !== 'object' || task === null) continue
        task.id = typeof task.id === 'string' ? task.id : ''
        task.title = typeof task.title === 'string' ? task.title : ''
        task.status = TASK_STATUSES.includes(task.status) ? task.status : 'todo'
        task.depends_on = Array.isArray(task.depends_on) ? task.depends_on.filter((x) => typeof x === 'string') : []
        // Поля карточки для локальной модели (ТЗ §12.3 п.2). Необязательны:
        // без них задача просто уйдёт на облако, и это будет названо.
        task.where = typeof task.where === 'string' ? task.where : ''
        task.done = typeof task.done === 'string' ? task.done : ''
        task.excluded = typeof task.excluded === 'string' ? task.excluded : ''
        // Ссылка на карточку постановки из прежнего плана (`task` в
        // roadmap.yaml). Плагин по ней ничего не читает, но потерять её
        // нельзя: по этому имени находят саму постановку.
        task.card = typeof task.card === 'string' ? task.card : ''
        task.estimated_tokens =
          typeof task.estimated_tokens === 'number' && Number.isFinite(task.estimated_tokens)
            ? task.estimated_tokens
            : 0
        task.splittable = task.splittable === true
      }
    }
  }

  return data
}

/** Пишет план на диск. Дата обновления ставится автоматически. */
export function writeRoadmap(path, data) {
  const payload = { ...data, updated: new Date().toISOString().slice(0, 10) }
  mkdirSync(dirname(path), { recursive: true })
  const header = '# План работ. Правится в ходе работы; каждая правка попадает в log.\n'
  writeFileSync(path, `${header}${stringifyYaml(payload)}\n`, 'utf8')
  return payload
}

/** Все задачи плоским списком с путём до них. */
export function allTasks(data) {
  const tasks = []
  for (const epic of data.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        tasks.push({
          ...task,
          epicId: epic.id,
          epicTitle: epic.title,
          storyId: story.id,
          storyTitle: story.title,
        })
      }
    }
  }
  return tasks
}

/** Карта «ID задачи → задача». */
export function taskIndex(data) {
  const index = new Map()
  for (const task of allTasks(data)) {
    if (task.id !== '') index.set(task.id, task)
  }
  return index
}

/**
 * Готова ли задача к работе: не сделана, не отброшена, не заблокирована,
 * и все её зависимости закрыты.
 */
export function isReady(task, index) {
  if (task.status !== 'todo') return false
  for (const dependency of task.depends_on ?? []) {
    const target = index.get(dependency)
    // Зависимость на неизвестную задачу считается невыполненной: молча
    // пропустить её значило бы запустить работу, которая сломает следующую.
    if (target === undefined) return false
    if (target.status !== 'done') return false
  }
  return true
}

/**
 * Задачи, готовые к работе, в порядке плана.
 * Блокирующие задачи исключаются: их нельзя начинать до решения.
 */
export function readyTasks(data) {
  const index = taskIndex(data)
  const blocked = blockedTaskIds(data)
  return allTasks(data).filter((task) => isReady(task, index) && !blocked.has(task.id))
}

/**
 * ID задач, которые прямо названы в блокерах.
 *
 * Закрытые блокеры (`resolved: true`) не учитываются: иначе задача навсегда
 * осталась бы заблокированной после того, как решение приняли. Именно этот
 * дефект и всплыл на живом прогоне: после `unblock` задача не вернулась в
 * готовые.
 */
export function blockedTaskIds(data) {
  const ids = new Set()
  for (const blocker of data.blockers ?? []) {
    if (blocker === null || typeof blocker !== 'object') continue
    if (blocker.resolved === true) continue
    const list = Array.isArray(blocker.blocks) ? blocker.blocks : []
    for (const id of list) if (typeof id === 'string') ids.add(id)
  }
  return ids
}

/**
 * Проверяет граф зависимостей.
 *
 * Ловится: ссылка на неизвестную задачу, дубли ID, цикл. Возвращает находки
 * с уровнем: `error` мешает работать, `warning` — нет.
 */
export function checkGraph(data) {
  const findings = []
  const add = (level, code, message, where) => findings.push({ level, code, message, where })

  const tasks = allTasks(data)
  const seen = new Map()
  for (const task of tasks) {
    if (task.id === '') {
      add('error', 'no-id', 'Задача без id', `${task.epicId}/${task.storyId}`)
      continue
    }
    if (seen.has(task.id)) {
      add('error', 'duplicate-id', `ID ${task.id} встречается дважды`, task.id)
    } else {
      seen.set(task.id, task)
    }
  }

  for (const task of tasks) {
    for (const dependency of task.depends_on ?? []) {
      if (!seen.has(dependency)) {
        add('error', 'unknown-dependency', `Зависимость на неизвестную задачу: ${dependency}`, task.id)
      }
    }
  }

  // Циклы: обход в глубину с отметками «в процессе» и «закрыто».
  const color = new Map()
  const visit = (id, trail) => {
    if (color.get(id) === 'done') return
    if (color.get(id) === 'open') {
      add('error', 'cycle', `Цикл зависимостей: ${[...trail, id].join(' → ')}`, id)
      return
    }
    color.set(id, 'open')
    const task = seen.get(id)
    for (const dependency of task?.depends_on ?? []) {
      if (seen.has(dependency)) visit(dependency, [...trail, id])
    }
    color.set(id, 'done')
  }
  for (const id of seen.keys()) visit(id, [])

  // Эпики без сторис и сторис без задач — не ошибка, но план неполон.
  for (const epic of data.epics ?? []) {
    if ((epic.stories ?? []).length === 0) {
      add('warning', 'empty-epic', 'В эпике нет сторис', epic.id ?? '')
    }
    for (const story of epic.stories ?? []) {
      if ((story.tasks ?? []).length === 0) {
        add('warning', 'empty-story', 'В сторис нет задач', `${epic.id}/${story.id}`)
      }
    }
  }
  // Блокер, ссылающийся на неизвестную задачу.
  for (const blocker of data.blockers ?? []) {
    if (blocker === null || typeof blocker !== 'object') continue
    for (const id of Array.isArray(blocker.blocks) ? blocker.blocks : []) {
      if (!seen.has(id)) {
        add('warning', 'blocker-unknown', `Блокер ссылается на неизвестную задачу: ${id}`, blocker.id ?? '')
      }
    }
  }

  const errors = findings.filter((item) => item.level === 'error').length
  return { ok: errors === 0, findings, errors, warnings: findings.length - errors }
}

/** Сводка по плану: числа и состояние. */
export function sprintSummary(data) {
  const tasks = allTasks(data)
  const counts = { todo: 0, doing: 0, done: 0, blocked: 0, dropped: 0 }
  for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1

  const ready = readyTasks(data)
  const activeBlockers = (data.blockers ?? []).filter(
    (blocker) => blocker !== null && typeof blocker === 'object' && blocker.resolved !== true,
  )

  return {
    epics: (data.epics ?? []).length,
    stories: (data.epics ?? []).reduce((sum, epic) => sum + (epic.stories ?? []).length, 0),
    tasks: tasks.length,
    // Активные — все, кроме отброшенных. Отброшенная задача не является
    // незакрытой работой, и держать её в знаменателе значит занижать процент:
    // 5 сделано из 7 активных (71 %), а не 5 из 10 (50 %) при трёх отброшенных.
    active: tasks.length - counts.dropped,
    counts,
    ready: ready.length,
    next: ready[0] ?? null,
    blockers: activeBlockers,
    done: tasks.length - counts.dropped === 0
      ? 0
      : Math.round((counts.done / (tasks.length - counts.dropped)) * 100),
  }
}

/**
 * Дописывает запись в журнал плана.
 *
 * Живой список означает, что правки идут постоянно. Журнал нужен, чтобы
 * понимать, кто и когда сдвинул задачу, — иначе «почему это сделано» теряется.
 */
export function appendLog(data, entry) {
  const log = Array.isArray(data.log) ? data.log : []
  log.push({
    at: new Date().toISOString().slice(0, 10),
    what: entry.what,
    ...(entry.task === undefined ? {} : { task: entry.task }),
  })
  // Держим последние 200 записей: журнал — для недавней истории, а не архив.
  return { ...data, log: log.slice(-200) }
}

/**
 * Меняет статус задачи и фиксирует правку в журнале.
 * Возвращает `{ ok, data, reason }`; при ошибке данные не меняются.
 */
export function setTaskStatus(data, taskId, status) {
  if (!TASK_STATUSES.includes(status)) {
    return { ok: false, reason: `неизвестный статус "${status}", допустимо: ${TASK_STATUSES.join(', ')}` }
  }
  for (const epic of data.epics ?? []) {
    for (const story of epic.stories ?? []) {
      for (const task of story.tasks ?? []) {
        if (task.id !== taskId) continue
        const before = task.status
        task.status = status
        const next = appendLog(data, {
          what: `статус ${taskId}: ${before} → ${status}`,
          task: taskId,
        })
        return { ok: true, data: next }
      }
    }
  }
  return { ok: false, reason: `задача не найдена: ${taskId}` }
}

/**
 * Задачи, зависящие от указанной (прямо или через цепочку).
 *
 * Нужно для определения блокера по ТЗ §11.2: решение переписывает то, что
 * идёт после. Если у задачи нет зависимых, она не блокер — её откладывают.
 */
export function dependents(data, taskId) {
  const tasks = allTasks(data)
  const result = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (const task of tasks) {
      if (result.has(task.id)) continue
      if (task.id === taskId) continue
      const depends = task.depends_on ?? []
      if (depends.includes(taskId) || depends.some((id) => result.has(id))) {
        result.add(task.id)
        changed = true
      }
    }
  }
  return [...result]
}

/**
 * Подпись задачи для человека: `ID (название)`.
 *
 * ЗАЧЕМ. Правило проекта требует пояснять каждый номер: `WPN-02 (оружие
 * ближнего боя)`. Правило было, а инструменты печатали `WPN-02` без
 * пояснения — и модель копировала этот стиль в ответы. Просьба в правилах
 * слабее примера в выводе инструмента, поэтому пример исправлен здесь.
 *
 * @param id идентификатор задачи
 * @param title название
 * @returns `ID (название)`, только название или только ID
 */
export function label(id, title) {
  const code = typeof id === 'string' ? id.trim() : ''
  const name = typeof title === 'string' ? title.trim() : ''
  if (code === '') return name
  if (name === '') return code
  return `${code} (${name})`
}

/** Человеческая строка статуса одной задачи. */
export function describeTask(task) {
  const mark = { todo: '[ ]', doing: '[~]', done: '[x]', blocked: '[!]', dropped: '[-]' }
  const parts = [`${mark[task.status] ?? '[?]'} ${label(task.id, task.title)}`]
  if ((task.depends_on ?? []).length > 0) parts.push(`(после: ${task.depends_on.join(', ')})`)
  return parts.join(' ')
}
