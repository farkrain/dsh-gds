/**
 * Тесты YAML-подмножества и модуля спринта.
 *
 * YAML проверяется в обе стороны: разбор → запись → разбор даёт те же данные.
 * Это важно, потому что план работ правится программой и человеком по очереди.
 *
 * Запуск: node tests/sprint.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  EMPTY_ROADMAP,
  TASK_STATUSES,
  allTasks,
  appendLog,
  blockedTaskIds,
  checkGraph,
  dependents,
  describeTask,
  detectForeignFormat,
  isReady,
  label,
  normalizeRoadmap,
  readRoadmap,
  readyTasks,
  setTaskStatus,
  sprintSummary,
  taskIndex,
  writeRoadmap,
} from '../plugin/sprint.mjs'
import { parseScalar, parseYaml, stringifyYaml } from '../plugin/yaml.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-sprint-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

/** План с двумя эпиками, зависимостями и блокером. */
function sampleRoadmap() {
  return {
    version: 1,
    updated: '2026-12-12',
    epics: [
      {
        id: 'EP-01',
        title: 'Основа',
        status: 'active',
        stories: [
          {
            id: 'ST-01',
            title: 'Ядро',
            status: 'active',
            tasks: [
              { id: 'T-01', title: 'Каркас', status: 'done', depends_on: [] },
              { id: 'T-02', title: 'Формула', status: 'todo', depends_on: ['T-01'] },
              { id: 'T-03', title: 'Крит', status: 'todo', depends_on: ['T-02'] },
            ],
          },
        ],
      },
      {
        id: 'EP-02',
        title: 'Интерфейс',
        status: 'planned',
        stories: [
          {
            id: 'ST-02',
            title: 'HUD',
            status: 'planned',
            tasks: [{ id: 'T-04', title: 'Полоса здоровья', status: 'todo', depends_on: [] }],
          },
        ],
      },
    ],
    blockers: [],
    log: [],
  }
}

// ── YAML: скаляры ────────────────────────────────────────────────────────────

check('parseScalar: числа, булевы, null, строки', () => {
  assert.equal(parseScalar('42'), 42)
  assert.equal(parseScalar('-7'), -7)
  assert.equal(parseScalar('3.5'), 3.5)
  assert.equal(parseScalar('true'), true)
  assert.equal(parseScalar('false'), false)
  assert.equal(parseScalar('null'), null)
  assert.equal(parseScalar('~'), null)
  assert.equal(parseScalar(''), null)
  assert.equal(parseScalar('текст'), 'текст')
})

check('parseScalar: кавычки снимаются', () => {
  assert.equal(parseScalar('"с пробелом"'), 'с пробелом')
  assert.equal(parseScalar("'одинарные'"), 'одинарные')
  assert.equal(parseScalar('"42"'), '42')
})

check('parseScalar: однострочный список', () => {
  assert.deepEqual(parseScalar('[a, b, c]'), ['a', 'b', 'c'])
  assert.deepEqual(parseScalar('[]'), [])
  assert.deepEqual(parseScalar('[1, 2]'), [1, 2])
})

// ── YAML: структуры ──────────────────────────────────────────────────────────

check('parseYaml: плоский словарь', () => {
  const result = parseYaml('name: проект\nversion: 3\nactive: true\n')
  assert.deepEqual(result, { name: 'проект', version: 3, active: true })
})

check('parseYaml: вложенные словари', () => {
  const result = parseYaml('outer:\n  inner: 1\n  deep:\n    value: да\n')
  assert.deepEqual(result, { outer: { inner: 1, deep: { value: 'да' } } })
})

check('parseYaml: список скаляров', () => {
  assert.deepEqual(parseYaml('items:\n  - один\n  - два\n'), { items: ['один', 'два'] })
})

check('parseYaml: список словарей', () => {
  const text = 'epics:\n  - id: EP-01\n    title: Первый\n  - id: EP-02\n    title: Второй\n'
  assert.deepEqual(parseYaml(text), {
    epics: [
      { id: 'EP-01', title: 'Первый' },
      { id: 'EP-02', title: 'Второй' },
    ],
  })
})

check('parseYaml: вложенность списков в словарях', () => {
  const text = [
    'epics:',
    '  - id: EP-01',
    '    stories:',
    '      - id: ST-01',
    '        tasks:',
    '          - id: T-01',
    '            status: todo',
  ].join('\n')
  assert.deepEqual(parseYaml(text), {
    epics: [{ id: 'EP-01', stories: [{ id: 'ST-01', tasks: [{ id: 'T-01', status: 'todo' }] }] }],
  })
})

check('parseYaml: комментарии и пустые строки игнорируются', () => {
  const text = '# заголовок\n\nname: проект  # пояснение\n\n# ещё\nversion: 2\n'
  assert.deepEqual(parseYaml(text), { name: 'проект', version: 2 })
})

check('parseYaml: решётка внутри кавычек не комментарий', () => {
  assert.deepEqual(parseYaml('tag: "цвет #1"\n'), { tag: 'цвет #1' })
})

check('parseYaml: пустой ввод даёт null', () => {
  assert.equal(parseYaml(''), null)
  assert.equal(parseYaml('\n\n# только комментарий\n'), null)
})

check('parseYaml: пустой список и пустой словарь', () => {
  assert.deepEqual(parseYaml('items: []\nmap: {}\n'), { items: [], map: {} })
})

check('parseYaml: ошибка отступа сообщает номер строки', () => {
  assert.throws(() => parseYaml('a:\n    b: 1\n  c: 2\n'), /строка \d+/)
})

check('parseYaml: табуляция отклоняется', () => {
  assert.throws(() => parseYaml('a:\n\tb: 1\n'), /табуляц/)
})

// ── YAML: блочные скаляры ────────────────────────────────────────────────────
//
// Нужны для патчей Cordis: длинные тексты секций промта пишутся через `|`
// и `>`. Без них собственный парсер не читал даже патч своего же плагина,
// и приходилось разбирать тот же файл регулярками — второй способ читать
// одно и то же.

check('parseYaml: литерал | сохраняет переводы строк', () => {
  const text = 'section: |\n  первая\n  вторая\n'
  assert.deepEqual(parseYaml(text), { section: 'первая\nвторая' })
})

check('parseYaml: свёрнутый > склеивает строки пробелом', () => {
  const text = 'section: >\n  первая\n  вторая\n'
  assert.deepEqual(parseYaml(text), { section: 'первая вторая' })
})

check('parseYaml: >- без хвостового перевода', () => {
  const text = 'section: >-\n  первая\n  вторая\nnext: 1\n'
  assert.deepEqual(parseYaml(text), { section: 'первая вторая', next: 1 })
})

check('parseYaml: пустая строка в свёрнутом блоке — перевод строки', () => {
  const text = 'section: >-\n  абзац один\n\n  абзац два\n'
  assert.deepEqual(parseYaml(text), { section: 'абзац один\nабзац два' })
})

check('parseYaml: решётка внутри блочного скаляра — текст, а не комментарий', () => {
  const text = 'section: |\n  заголовок\n  # это часть текста\n'
  assert.deepEqual(parseYaml(text), { section: 'заголовок\n# это часть текста' })
})

check('parseYaml: блок заканчивается на меньшем отступе', () => {
  const text = 'section: |\n  текст\nnext: 2\n'
  assert.deepEqual(parseYaml(text), { section: 'текст', next: 2 })
})

check('parseYaml: патч вида «- insert:» со списком внутри', () => {
  // Форма патча Cordis: верхний уровень — список, у элемента ключ `insert`
  // с вложенным списком на большем отступе.
  const text = ['- insert:', '    - id: a', '      name: pkg-a', '- id: b', '  disabled: true', ''].join('\n')
  assert.deepEqual(parseYaml(text), [
    { insert: [{ id: 'a', name: 'pkg-a' }] },
    { id: 'b', disabled: true },
  ])
})

check('parseYaml: блочный скаляр внутри вложенного словаря', () => {
  const text = [
    '- id: preset',
    '  config:',
    '    prefix: >-',
    '      строка один',
    '      строка два',
    '    order: 2',
    '',
  ].join('\n')
  assert.deepEqual(parseYaml(text), [
    { id: 'preset', config: { prefix: 'строка один строка два', order: 2 } },
  ])
})

// ── YAML: запись ─────────────────────────────────────────────────────────────

check('stringifyYaml: простой словарь', () => {
  assert.equal(stringifyYaml({ a: 1, b: 'текст' }), 'a: 1\nb: текст')
})

check('stringifyYaml: вложенность с отступами', () => {
  const text = stringifyYaml({ outer: { inner: 1 } })
  assert.equal(text, 'outer:\n  inner: 1')
})

check('stringifyYaml: список словарей', () => {
  const text = stringifyYaml({ epics: [{ id: 'EP-01', title: 'Первый' }] })
  assert.equal(text, 'epics:\n  - id: EP-01\n    title: Первый')
})

check('stringifyYaml: пустые контейнеры сохраняются', () => {
  assert.equal(stringifyYaml({ a: [], b: {} }), 'a: []\nb: {}')
})

check('stringifyYaml: строки с двоеточием берутся в кавычки', () => {
  const text = stringifyYaml({ title: 'Бой: основы' })
  assert.ok(text.includes('"'), text)
  assert.deepEqual(parseYaml(text), { title: 'Бой: основы' })
})

check('круговой обход: разбор → запись → разбор', () => {
  const original = sampleRoadmap()
  const text = stringifyYaml(original)
  const back = parseYaml(text)
  assert.deepEqual(back, original)
})

// ── план работ: чтение и запись ──────────────────────────────────────────────

check('readRoadmap: нет файла — понятная причина', () => {
  const result = readRoadmap(join(tmp, 'нет-файла.yaml'))
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('нет файла'))
})

check('writeRoadmap и readRoadmap: данные переживают круг', () => {
  const path = join(tmp, 'round.yaml')
  const original = sampleRoadmap()
  writeRoadmap(path, original)
  const read = readRoadmap(path)
  assert.equal(read.ok, true)
  assert.equal(read.data.epics.length, 2)
  assert.equal(allTasks(read.data).length, 4)
  assert.equal(read.data.updated.length, 10, 'дата обновления должна проставиться')
})

check('readRoadmap: битый YAML не роняет, а объясняет', () => {
  const path = join(tmp, 'broken.yaml')
  writeFileSync(path, 'a:\n    b: 1\n  c: 2\n', 'utf8')
  const result = readRoadmap(path)
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('не разобран'))
})

check('normalizeRoadmap: мусорные значения заменяются разумными', () => {
  const data = normalizeRoadmap({ epics: [{ id: 'EP', status: 'ерунда', stories: 'нет' }] })
  assert.equal(data.epics[0].status, 'planned')
  assert.deepEqual(data.epics[0].stories, [])
  assert.deepEqual(data.blockers, [])
  assert.deepEqual(data.log, [])
})

// ── чужой формат ─────────────────────────────────────────────────────────────

check('detectForeignFormat: наш формат проходит', () => {
  assert.equal(detectForeignFormat({ epics: [] }), null)
})

check('detectForeignFormat: дорожная карта проекта узнаётся', () => {
  const foreign = detectForeignFormat({
    meta: { name: 'проект' },
    stages: [{ id: 'base', items: [{ id: 'CORE-01' }, { id: 'CORE-02' }] }],
  })
  assert.ok(foreign !== null)
  assert.ok(foreign.includes('stages (1)'), foreign)
  assert.ok(foreign.includes('items (2)'), foreign)
})

check('detectForeignFormat: незнакомые ключи называются', () => {
  const foreign = detectForeignFormat({ что_то: 1, ещё: 2 })
  assert.ok(foreign.includes('незнакомые ключи'))
})

check('readRoadmap: чужой формат — не «ноль задач», а отказ с причиной', () => {
  const path = join(tmp, 'foreign.yaml')
  writeFileSync(path, 'meta:\n  name: проект\nstages:\n  - id: base\n    items:\n      - id: CORE-01\n', 'utf8')
  const result = readRoadmap(path)
  assert.equal(result.ok, false, 'чужой файл не должен читаться как пустой план')
  assert.ok(result.reason.includes('формат не наш'), result.reason)
  assert.ok(result.reason.includes('stages (1)'), result.reason)
  assert.equal(result.data, null)
})

// ── готовность и зависимости ─────────────────────────────────────────────────

check('isReady: задача без зависимостей готова', () => {
  const data = sampleRoadmap()
  const index = taskIndex(data)
  assert.equal(isReady(index.get('T-04'), index), true)
})

check('isReady: задача с закрытой зависимостью готова', () => {
  const data = sampleRoadmap()
  const index = taskIndex(data)
  assert.equal(isReady(index.get('T-02'), index), true)
})

check('isReady: задача с открытой зависимостью не готова', () => {
  const data = sampleRoadmap()
  const index = taskIndex(data)
  assert.equal(isReady(index.get('T-03'), index), false)
})

check('isReady: зависимость на неизвестную задачу не пропускает', () => {
  const data = sampleRoadmap()
  data.epics[1].stories[0].tasks[0].depends_on = ['T-НЕТ']
  const index = taskIndex(data)
  assert.equal(isReady(index.get('T-04'), index), false)
})

check('readyTasks: возвращает только готовые, в порядке плана', () => {
  const data = sampleRoadmap()
  const ready = readyTasks(data)
  assert.deepEqual(ready.map((t) => t.id), ['T-02', 'T-04'])
})

check('readyTasks: блокер исключает задачу из готовых', () => {
  const data = sampleRoadmap()
  data.blockers = [{ id: 'B-01', title: 'Нет формулы', blocks: ['T-02'], resolved: false }]
  const ready = readyTasks(data)
  assert.ok(!ready.some((t) => t.id === 'T-02'))
  assert.ok(ready.some((t) => t.id === 'T-04'))
})

check('blockedTaskIds: собирает из всех блокеров', () => {
  const data = sampleRoadmap()
  data.blockers = [
    { id: 'B-01', blocks: ['T-02'] },
    { id: 'B-02', blocks: ['T-03', 'T-04'] },
  ]
  assert.deepEqual([...blockedTaskIds(data)].sort(), ['T-02', 'T-03', 'T-04'])
})

check('blockedTaskIds: закрытый блокер не блокирует', () => {
  const data = sampleRoadmap()
  data.blockers = [{ id: 'B-01', blocks: ['T-02'], resolved: true }]
  assert.deepEqual([...blockedTaskIds(data)], [])
})

check('закрытие блокера возвращает задачу в готовые', () => {
  const data = sampleRoadmap()
  data.blockers = [{ id: 'B-01', blocks: ['T-02'], resolved: false }]
  assert.ok(!readyTasks(data).some((t) => t.id === 'T-02'))

  data.blockers[0].resolved = true
  assert.ok(readyTasks(data).some((t) => t.id === 'T-02'))
})

check('dependents: находит прямые и косвенные зависимости', () => {
  const data = sampleRoadmap()
  assert.deepEqual(dependents(data, 'T-01').sort(), ['T-02', 'T-03'])
  assert.deepEqual(dependents(data, 'T-02'), ['T-03'])
  assert.deepEqual(dependents(data, 'T-04'), [])
})

// ── проверка графа ───────────────────────────────────────────────────────────

check('checkGraph: чистый план без находок', () => {
  const result = checkGraph(sampleRoadmap())
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.errors, 0)
})

check('checkGraph: неизвестная зависимость — ошибка', () => {
  const data = sampleRoadmap()
  data.epics[1].stories[0].tasks[0].depends_on = ['T-НЕТ']
  const result = checkGraph(data)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'unknown-dependency'))
})

check('checkGraph: дубль ID — ошибка', () => {
  const data = sampleRoadmap()
  data.epics[1].stories[0].tasks[0].id = 'T-01'
  const result = checkGraph(data)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'duplicate-id'))
})

check('checkGraph: цикл зависимостей ловится', () => {
  const data = sampleRoadmap()
  const tasks = data.epics[0].stories[0].tasks
  tasks[0].depends_on = ['T-03']
  const result = checkGraph(data)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'cycle'))
})

check('checkGraph: эпик без сторис — предупреждение', () => {
  const data = sampleRoadmap()
  data.epics.push({ id: 'EP-03', title: 'Пустой', status: 'planned', stories: [] })
  const result = checkGraph(data)
  assert.equal(result.ok, true)
  assert.ok(result.findings.some((f) => f.code === 'empty-epic' && f.level === 'warning'))
})

check('checkGraph: блокер на неизвестную задачу — предупреждение', () => {
  const data = sampleRoadmap()
  data.blockers = [{ id: 'B-01', title: 'Нет', blocks: ['T-НЕТ'] }]
  const result = checkGraph(data)
  assert.ok(result.findings.some((f) => f.code === 'blocker-unknown'))
})

// ── сводка ───────────────────────────────────────────────────────────────────

check('sprintSummary: считает задачи по статусам', () => {
  const summary = sprintSummary(sampleRoadmap())
  assert.equal(summary.epics, 2)
  assert.equal(summary.stories, 2)
  assert.equal(summary.tasks, 4)
  assert.equal(summary.counts.done, 1)
  assert.equal(summary.counts.todo, 3)
  assert.equal(summary.done, 25)
})

check('sprintSummary: называет следующую задачу', () => {
  const summary = sprintSummary(sampleRoadmap())
  assert.equal(summary.next.id, 'T-02')
})

check('sprintSummary: пустой план не делит на ноль', () => {
  const summary = sprintSummary(structuredClone(EMPTY_ROADMAP))
  assert.equal(summary.tasks, 0)
  assert.equal(summary.done, 0)
  assert.equal(summary.next, null)
})

check('sprintSummary: решённый блокер не считается активным', () => {
  const data = sampleRoadmap()
  data.blockers = [{ id: 'B-01', title: 'Старый', blocks: ['T-02'], resolved: true }]
  assert.equal(sprintSummary(data).blockers.length, 0)
})

// ── правка статуса ───────────────────────────────────────────────────────────

check('setTaskStatus: меняет статус и пишет в журнал', () => {
  const data = sampleRoadmap()
  const result = setTaskStatus(data, 'T-02', 'done')
  assert.equal(result.ok, true)
  const index = taskIndex(result.data)
  assert.equal(index.get('T-02').status, 'done')
  assert.equal(result.data.log.length, 1)
  assert.ok(result.data.log[0].what.includes('T-02'))
})

check('setTaskStatus: после закрытия зависимость открывает следующую', () => {
  const data = sampleRoadmap()
  const before = readyTasks(data).map((t) => t.id)
  assert.ok(!before.includes('T-03'))
  const result = setTaskStatus(data, 'T-02', 'done')
  const after = readyTasks(result.data).map((t) => t.id)
  assert.ok(after.includes('T-03'))
})

check('setTaskStatus: неизвестный статус отклоняется', () => {
  const result = setTaskStatus(sampleRoadmap(), 'T-01', 'готово')
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('неизвестный статус'))
})

check('setTaskStatus: неизвестная задача отклоняется', () => {
  const result = setTaskStatus(sampleRoadmap(), 'T-НЕТ', 'done')
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('не найдена'))
})

check('допустимые статусы совпадают с описанием', () => {
  assert.deepEqual(TASK_STATUSES, ['todo', 'doing', 'done', 'blocked', 'dropped'])
})

check('appendLog: журнал ограничен 200 записями', () => {
  let data = structuredClone(EMPTY_ROADMAP)
  for (let i = 0; i < 250; i += 1) data = appendLog(data, { what: `правка ${i}` })
  assert.equal(data.log.length, 200)
  assert.ok(data.log.at(-1).what.includes('249'))
})

// ── описание задачи ──────────────────────────────────────────────────────────

check('describeTask: статусы читаются по меткам', () => {
  assert.ok(describeTask({ id: 'T-1', title: 'А', status: 'done' }).startsWith('[x]'))
  assert.ok(describeTask({ id: 'T-1', title: 'А', status: 'todo' }).startsWith('[ ]'))
  assert.ok(describeTask({ id: 'T-1', title: 'А', status: 'doing' }).startsWith('[~]'))
  assert.ok(describeTask({ id: 'T-1', title: 'А', status: 'blocked' }).startsWith('[!]'))
})

check('describeTask: зависимости показываются', () => {
  const text = describeTask({ id: 'T-2', title: 'Б', status: 'todo', depends_on: ['T-1'] })
  assert.ok(text.includes('после: T-1'), text)
})

// ── ID с пояснением ──────────────────────────────────────────────────────────
//
// Правило проекта: каждый номер для человека — с названием в скобках. Правило
// было, а инструменты печатали голый ID, и модель копировала этот стиль в
// ответы. Здесь закреплено, что инструмент сам показывает пример правильно.

check('label: ID с названием в скобках', () => {
  assert.equal(label('WPN-02', 'оружие ближнего боя'), 'WPN-02 (оружие ближнего боя)')
})

check('label: пустое название даёт только ID', () => {
  assert.equal(label('WPN-02', ''), 'WPN-02')
  assert.equal(label('WPN-02', undefined), 'WPN-02')
})

check('label: пустой ID даёт только название', () => {
  assert.equal(label('', 'оружие ближнего боя'), 'оружие ближнего боя')
  assert.equal(label(undefined, 'оружие ближнего боя'), 'оружие ближнего боя')
})

check('label: пусто и там и там — пустая строка', () => {
  assert.equal(label('', ''), '')
})

check('label: пробелы по краям не удваиваются', () => {
  assert.equal(label('  WPN-02  ', '  оружие  '), 'WPN-02 (оружие)')
})

check('describeTask: ID идёт с пояснением', () => {
  const text = describeTask({ id: 'WPN-02', title: 'оружие ближнего боя', status: 'todo' })
  assert.equal(text, '[ ] WPN-02 (оружие ближнего боя)')
})

// ── шаблон ───────────────────────────────────────────────────────────────────

check('шаблон sprint.yaml читается без ошибок', () => {
  const result = readRoadmap(join(ROOT, 'templates', 'production', 'sprint.yaml'))
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.data.epics.length, 1)
  assert.equal(allTasks(result.data).length, 2)
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
