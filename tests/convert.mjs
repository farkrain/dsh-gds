/**
 * Тесты переноса плана из старого формата в формат плагина.
 *
 * ЗАЧЕМ ОТДЕЛЬНЫЙ НАБОР. Конвертация — единственное место, где данные
 * проекта проходят через преобразование. Ошибка здесь не видна глазами:
 * 62 строки не сравнивают вручную, а «вроде всё на месте» — не проверка.
 * Поэтому считаем: сколько было шагов, сколько стало задач, совпадают ли
 * статусы, не потерялись ли зависимости.
 *
 * Запуск: node tests/convert.mjs
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  ITEM_STATUS,
  STAGE_STATUS,
  allItems,
  applyConversion,
  planConversion,
  readLegacyPlan,
  sprintToYaml,
  toPlanDoc,
  toSprint,
} from '../tools/gds-convert.mjs'
import { checkGraph, readRoadmap } from '../plugin/sprint.mjs'
import { parseYaml } from '../plugin/yaml.mjs'

let failures = 0
let passed = 0
function check(label, run) {
  try {
    run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const dirs = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'gds-conv-'))
  dirs.push(dir)
  return dir
}

/** Старый план: два этапа, разные статусы, зависимость и «ждёт владельца». */
const LEGACY = `meta:
  title: Тестовый план

stages:
  - id: base
    title: ПА-0. Основа
    status: done
    goal: Фундамент проекта
    items:
      - id: CORE-01
        title: Авторизация
        status: done
        detail: Вход и восстановление сессии работают
        link: server
      - id: CORE-02
        title: Мир
        status: wip
        detail: Город и пустошь
        link: src
        blocked_by: [CORE-01]
  - id: alpha
    title: ПА-1. Альфа
    status: current
    goal: Первая играбельная версия
    items:
      - id: ALP-01
        title: Арт-конвейер
        status: blocked
        detail: Модели готовы, ждём решения
        link: art_raw
        blocked_by: [owner]
      - id: ALP-02
        title: Звук
        status: todo
        detail: Три петли и десять эффектов
        link: art_raw/audio
        task: POOL-7
        blocked_by: [GHOST-99]
  - id: frozen
    title: ПА-2. Замороженный
    status: paused
    goal: Отложено до решения
    items: []
`

function legacyFile(text = LEGACY) {
  const dir = tempDir()
  const path = join(dir, 'roadmap.yaml')
  writeFileSync(path, text, 'utf8')
  return path
}

// ── разбор старого плана ─────────────────────────────────────────────────────

check('readLegacyPlan: файл разобран', () => {
  const read = readLegacyPlan(legacyFile())
  assert.equal(read.ok, true, read.reason)
  assert.equal(read.data.stages.length, 3)
})

check('readLegacyPlan: нет файла — понятная причина', () => {
  const read = readLegacyPlan(join(tempDir(), 'нет.yaml'))
  assert.equal(read.ok, false)
  assert.ok(read.reason.includes('нет файла'), read.reason)
})

check('readLegacyPlan: файл без этапов не считается планом', () => {
  const dir = tempDir()
  const path = join(dir, 'пусто.yaml')
  writeFileSync(path, 'meta:\n  title: пусто\n', 'utf8')
  const read = readLegacyPlan(path)
  assert.equal(read.ok, false)
  assert.ok(read.reason.includes('нет списка этапов'), read.reason)
})

check('allItems: собирает шаги всех этапов', () => {
  const read = readLegacyPlan(legacyFile())
  assert.equal(allItems(read.data).length, 4)
})

// ── статусы ──────────────────────────────────────────────────────────────────

check('статусы этапов: каждое значение старого формата имеет пару', () => {
  // `paused` раньше не было в спринте: этап «на паузе» становился
  // «отброшено». Это разные вещи, и разница выяснилась бы у владельца.
  for (const [from, to] of Object.entries(STAGE_STATUS)) {
    assert.ok(typeof to === 'string' && to !== '', `${from} → ${to}`)
  }
  assert.equal(STAGE_STATUS.paused, 'paused')
  assert.equal(STAGE_STATUS.current, 'active')
})

check('статусы шагов: каждое значение старого формата имеет пару', () => {
  assert.equal(ITEM_STATUS.wip, 'doing')
  assert.equal(ITEM_STATUS.done, 'done')
  assert.equal(ITEM_STATUS.blocked, 'blocked')
})

check('toSprint: статусы перенесены без потерь', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const statuses = data.epics.map((epic) => epic.status)
  assert.deepEqual(statuses, ['done', 'active', 'paused'])

  const tasks = data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  assert.deepEqual(
    tasks.map((task) => task.status),
    ['done', 'doing', 'blocked', 'todo'],
  )
})

check('toSprint: неизвестный статус не роняет перенос', () => {
  const text = LEGACY.replace('status: wip', 'status: придуманный')
  const read = readLegacyPlan(legacyFile(text))
  const { data, notes } = toSprint(read.data)
  const tasks = data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  const world = tasks.find((task) => task.id === 'CORE-02')
  assert.equal(world.status, 'todo')
  assert.ok(notes.some((note) => note.includes('придуманный')), notes.join(' | '))
})

// ── сохранность данных ───────────────────────────────────────────────────────

check('toSprint: ни один шаг не потерян', () => {
  const read = readLegacyPlan(legacyFile())
  const before = allItems(read.data).length
  const { data } = toSprint(read.data)
  const after = data.epics.reduce(
    (sum, epic) => sum + epic.stories.reduce((n, story) => n + story.tasks.length, 0),
    0,
  )
  assert.equal(after, before, `было ${before}, стало ${after}`)
})

check('toSprint: detail стал критерием приёмки', () => {
  // В старом плане detail — «что сделать и как понять, что готово».
  // Это и есть поле done у задачи; потерять его значит отдать
  // исполнителю задачу без критерия.
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const task = data.epics[0].stories[0].tasks[0]
  assert.ok(task.done.includes('Вход и восстановление'), task.done)
})

check('toSprint: link стал полем where', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  assert.equal(data.epics[0].stories[0].tasks[0].where, 'server')
})

check('toSprint: ссылка на карточку сохранена', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const tasks = data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  assert.equal(tasks.find((task) => task.id === 'ALP-02').card, 'POOL-7')
})

check('toSprint: id этапа сохранён', () => {
  // По нему ищут в старых документах и коммитах.
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  assert.deepEqual(
    data.epics.map((epic) => epic.id),
    ['base', 'alpha', 'frozen'],
  )
})

check('toSprint: крупная задача связана с эпиком', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  assert.deepEqual(
    data.epics.map((epic) => epic.plan),
    ['PL-01', 'PL-02', 'PL-03'],
  )
})

// ── зависимости и блокеры ────────────────────────────────────────────────────

check('toSprint: обычная зависимость стала depends_on', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const tasks = data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  assert.deepEqual(tasks.find((task) => task.id === 'CORE-02').depends_on, ['CORE-01'])
})

check('toSprint: owner стал блокером, а не зависимостью', () => {
  // `owner` — не задача. Ссылка на неё сломала бы граф.
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const blocker = data.blockers.find((item) => item.blocks.includes('ALP-01'))
  assert.ok(blocker !== undefined, 'блокер для ALP-01 не создан')
  assert.ok(blocker.title.includes('решения владельца'), blocker.title)

  const tasks = data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  const alp = tasks.find((task) => task.id === 'ALP-01')
  assert.deepEqual(alp.depends_on, [], 'owner не должен попасть в depends_on')
})

check('toSprint: ссылка на неизвестный шаг стала блокером', () => {
  // Отбросить молча нельзя: задача выглядела бы готовой к работе,
  // хотя ждёт неизвестно чего.
  const read = readLegacyPlan(legacyFile())
  const { data, notes } = toSprint(read.data)
  const blocker = data.blockers.find((item) => item.blocks.includes('ALP-02'))
  assert.ok(blocker !== undefined, 'блокер для ALP-02 не создан')
  assert.ok(blocker.title.includes('GHOST-99'), blocker.title)
  assert.ok(notes.some((note) => note.includes('GHOST-99')), notes.join(' | '))
})

// ── запись ───────────────────────────────────────────────────────────────────

check('sprintToYaml: результат разбирается обратно', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  const back = parseYaml(sprintToYaml(data))
  assert.equal(back.epics.length, 3)
  assert.equal(back.blockers.length, 2)
})

check('sprintToYaml: двоеточие в тексте не ломает разбор', () => {
  // Заголовок вида «Бой: порядок ходов» без кавычек превратился бы
  // в новый ключ и потерялся бы.
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  data.epics[0].stories[0].tasks[0].title = 'Бой: порядок ходов'
  const back = parseYaml(sprintToYaml(data))
  assert.equal(back.epics[0].stories[0].tasks[0].title, 'Бой: порядок ходов')
})

check('sprintToYaml: апостроф в тексте не ломает разбор', () => {
  const read = readLegacyPlan(legacyFile())
  const { data } = toSprint(read.data)
  data.epics[0].stories[0].tasks[0].title = "Кнопка 'Отмена'"
  const back = parseYaml(sprintToYaml(data))
  assert.equal(back.epics[0].stories[0].tasks[0].title, "Кнопка 'Отмена'")
})

check('sprintToYaml: пустой список блокеров пишется валидно', () => {
  const read = readLegacyPlan(legacyFile(LEGACY.replace(/        blocked_by: .*\n/g, '')))
  const { data } = toSprint(read.data)
  const back = parseYaml(sprintToYaml(data))
  assert.deepEqual(back.blockers, [])
})

check('toPlanDoc: таблица на каждый этап', () => {
  const read = readLegacyPlan(legacyFile())
  const doc = toPlanDoc(read.data)
  assert.ok(doc.includes('| PL-01 |'), doc.slice(0, 200))
  assert.ok(doc.includes('| PL-03 |'), 'третий этап должен быть в таблице')
  // Три этапа — три строки таблицы.
  const rows = doc.split('\n').filter((line) => /^\| PL-\d+ \|/.test(line))
  assert.equal(rows.length, 3)
})

check('toPlanDoc: вертикальная черта в тексте не ломает таблицу', () => {
  const text = LEGACY.replace('title: ПА-0. Основа', 'title: ПА-0. Основа | бой')
  const read = readLegacyPlan(legacyFile(text))
  const doc = toPlanDoc(read.data)
  const row = doc.split('\n').find((line) => line.startsWith('| PL-01 |'))
  // Четыре разделителя плюс замена: колонок ровно пять.
  assert.equal(row.split('|').length - 2, 5, row)
})

// ── прогон целиком ───────────────────────────────────────────────────────────

check('planConversion: --check ничего не пишет', () => {
  const target = tempDir()
  const plan = planConversion({ source: legacyFile(), target })
  assert.equal(plan.ok, true, plan.reason)
  assert.equal(plan.counts.items, 4)
  // Файлов на диске нет: план только посчитан.
  assert.throws(() => readFileSync(join(target, 'production', 'sprint.yaml'), 'utf8'))
})

check('applyConversion: создаёт каталоги и пишет файлы', () => {
  // Проверено прогоном: без mkdirSync запись падала с ENOENT.
  const target = tempDir()
  const plan = planConversion({ source: legacyFile(), target })
  const result = applyConversion(plan)
  assert.equal(result.written.length, 2)

  const read = readRoadmap(join(target, 'production', 'sprint.yaml'))
  assert.equal(read.ok, true, read.reason)
})

check('applyConversion: существующий план не перезаписывается', () => {
  const target = tempDir()
  const plan = planConversion({ source: legacyFile(), target })
  applyConversion(plan)
  const again = applyConversion(planConversion({ source: legacyFile(), target }))
  assert.equal(again.written.length, 0)
  assert.equal(again.skipped.length, 2)
})

check('applyConversion: --force перезаписывает', () => {
  const target = tempDir()
  applyConversion(planConversion({ source: legacyFile(), target }))
  const forced = applyConversion(planConversion({ source: legacyFile(), target }), { force: true })
  assert.equal(forced.written.length, 2)
})

check('перенесённый план проходит проверку графа', () => {
  // Главная проверка: плагин должен принять результат без замечаний.
  const target = tempDir()
  applyConversion(planConversion({ source: legacyFile(), target }))
  const read = readRoadmap(join(target, 'production', 'sprint.yaml'))
  const result = checkGraph(read.data)
  assert.equal(result.ok, true, `ошибок ${result.errors}: ${result.findings.map((item) => item.message).join('; ')}`)
  assert.equal(result.errors, 0)
})

check('перенесённый план виден сводке', () => {
  const target = tempDir()
  applyConversion(planConversion({ source: legacyFile(), target }))
  const read = readRoadmap(join(target, 'production', 'sprint.yaml'))
  const tasks = read.data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  assert.equal(tasks.length, 4)
  assert.equal(tasks.filter((task) => task.status === 'done').length, 1)
})

check('повторный перенос не дублирует задачи', () => {
  const target = tempDir()
  const plan = planConversion({ source: legacyFile(), target })
  applyConversion(plan, { force: true })
  applyConversion(planConversion({ source: legacyFile(), target }), { force: true })
  const read = readRoadmap(join(target, 'production', 'sprint.yaml'))
  const tasks = read.data.epics.flatMap((epic) => epic.stories.flatMap((story) => story.tasks))
  assert.equal(tasks.length, 4, `задач стало ${tasks.length}`)
})

for (const dir of dirs) rmSync(dir, { recursive: true, force: true })

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
