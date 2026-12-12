/**
 * Тесты памяти проекта: план крупных задач, STATE.md, журнал.
 *
 * Проверяется главное свойство: `STATE.md` собирается, а не пишется руками,
 * и остаётся одной страницей. Плюс связь двух уровней плана — крупная задача
 * в PLAN.md и эпик в sprint.yaml — не должна разъезжаться.
 *
 * Запуск: node tests/memory.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  PLAN_STATUSES,
  STATE_BUDGET,
  appendJournal,
  buildState,
  checkPlanLinks,
  emptyPlan,
  journalFile,
  listJournals,
  parseJournal,
  parsePlan,
  readJournal,
  readPlan,
  renderPlan,
  writePlan,
  writeState,
} from '../plugin/memory.mjs'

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-memory-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

let counter = 0
function tempDir() {
  counter += 1
  const dir = join(tmp, `case-${counter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const SAMPLE_PLAN = [
  '# План работ',
  '',
  '> Шапка плана.',
  '',
  '## Крупные задачи',
  '',
  '| ID | Задача | Зачем | Статус | Заметка |',
  '|---|---|---|---|---|',
  '| PL-01 | Управление в бою | Бой должен быть управляемым | active | ждёт ввода |',
  '| PL-02 | Реплики НПС | Мир должен говорить | planned | |',
  '| PL-03 | Экран боя | Нужен экран | done | |',
  '',
].join('\n')

function sampleSprint() {
  return {
    epics: [
      {
        id: 'EP-01',
        title: 'Боевое управление',
        plan: 'PL-01',
        status: 'active',
        stories: [
          {
            id: 'ST-01',
            title: 'Ввод',
            status: 'active',
            tasks: [
              { id: 'T-01', title: 'Каркас', status: 'done', depends_on: [] },
              { id: 'T-02', title: 'Формула', status: 'doing', depends_on: ['T-01'] },
              { id: 'T-03', title: 'Крит', status: 'todo', depends_on: ['T-02'] },
            ],
          },
        ],
      },
    ],
    blockers: [],
    log: [],
  }
}

// ── разбор PLAN.md ───────────────────────────────────────────────────────────

check('parsePlan: читает крупные задачи', () => {
  const plan = parsePlan(SAMPLE_PLAN)
  assert.equal(plan.items.length, 3)
  assert.equal(plan.items[0].id, 'PL-01')
  assert.equal(plan.items[0].title, 'Управление в бою')
  assert.equal(plan.items[0].why, 'Бой должен быть управляемым')
  assert.equal(plan.items[0].status, 'active')
})

check('parsePlan: незнакомый статус становится planned', () => {
  const plan = parsePlan('| ID | Задача | Зачем | Статус |\n|---|---|---|---|\n| PL-01 | А | Б | ерунда |\n')
  assert.equal(plan.items[0].status, 'planned')
})

check('parsePlan: без ID номера ставятся по порядку', () => {
  const plan = parsePlan('| Задача | Зачем |\n|---|---|\n| Первая | А |\n| Вторая | Б |\n')
  assert.deepEqual(plan.items.map((item) => item.id), ['PL-01', 'PL-02'])
})

check('parsePlan: пустой текст даёт пустой план', () => {
  assert.deepEqual(parsePlan('').items, [])
  assert.deepEqual(parsePlan('без таблиц').items, [])
})

check('parsePlan: таблица без колонки «задача» пропускается', () => {
  const plan = parsePlan('| ID | Статус |\n|---|---|\n| PL-01 | active |\n')
  assert.equal(plan.items.length, 0)
})

check('допустимые статусы крупной задачи', () => {
  assert.deepEqual(PLAN_STATUSES, ['planned', 'active', 'done', 'paused', 'dropped'])
})

// ── чтение и запись PLAN.md ──────────────────────────────────────────────────

check('readPlan: отсутствие файла — не ошибка', () => {
  const read = readPlan(join(tmp, 'нет.md'))
  assert.equal(read.ok, true)
  assert.deepEqual(read.items, [])
})

check('круговой обход плана: запись → чтение', () => {
  const dir = tempDir()
  const path = join(dir, 'PLAN.md')
  const data = {
    items: [
      { id: 'PL-01', title: 'Управление в бою', why: 'Надо', status: 'active', note: 'ждёт' },
      { id: 'PL-02', title: 'Реплики НПС', why: 'Мир', status: 'planned', note: '' },
    ],
  }
  writePlan(path, data)
  const read = readPlan(path)
  assert.equal(read.items.length, 2)
  assert.equal(read.items[0].title, 'Управление в бою')
  assert.equal(read.items[0].status, 'active')
})

check('renderPlan: сохраняет шапку файла', () => {
  const text = renderPlan({ items: [] }, SAMPLE_PLAN)
  assert.ok(text.includes('Шапка плана'), text.slice(0, 200))
})

check('renderPlan: экранирует вертикальную черту', () => {
  const text = renderPlan({
    items: [{ id: 'PL-01', title: 'a|b', why: '', status: 'planned', note: '' }],
  })
  assert.ok(text.includes('a\\|b'), text)
})

// ── связь плана и спринта ────────────────────────────────────────────────────

check('checkPlanLinks: связанный план без ошибок', () => {
  const result = checkPlanLinks(parsePlan(SAMPLE_PLAN), sampleSprint())
  assert.equal(result.ok, true, JSON.stringify(result.findings))
})

check('checkPlanLinks: эпик на неизвестную задачу — ошибка', () => {
  const sprint = sampleSprint()
  sprint.epics[0].plan = 'PL-99'
  const result = checkPlanLinks(parsePlan(SAMPLE_PLAN), sprint)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'unknown-plan'))
})

check('checkPlanLinks: эпик без ссылки — предупреждение', () => {
  const sprint = sampleSprint()
  sprint.epics[0].plan = ''
  const result = checkPlanLinks(parsePlan(SAMPLE_PLAN), sprint)
  assert.equal(result.ok, true, 'это предупреждение, а не ошибка')
  assert.ok(result.findings.some((f) => f.code === 'epic-without-plan'))
})

check('checkPlanLinks: нераспланированная задача — предупреждение', () => {
  const result = checkPlanLinks(parsePlan(SAMPLE_PLAN), sampleSprint())
  assert.ok(result.findings.some((f) => f.code === 'plan-without-epic' && f.where === 'PL-02'))
})

check('checkPlanLinks: закрытая задача без эпиков не предупреждает', () => {
  const result = checkPlanLinks(parsePlan(SAMPLE_PLAN), sampleSprint())
  assert.ok(!result.findings.some((f) => f.where === 'PL-03'), 'PL-03 закрыта')
})

// ── журнал ───────────────────────────────────────────────────────────────────

check('journalFile: направление становится именем файла', () => {
  const path = journalFile('E:\\j', 'бой')
  assert.ok(path.endsWith('бой.md'), path)
})

check('journalFile: опасные символы заменяются', () => {
  const path = journalFile('E:\\j', 'бой/подкаталог')
  assert.ok(!path.includes('/подкаталог'), path)
  assert.ok(path.endsWith('.md'))
})

check('journalFile: пустое направление становится «общее»', () => {
  assert.ok(journalFile('E:\\j', '').endsWith('общее.md'))
  assert.ok(journalFile('E:\\j', '   ').endsWith('общее.md'))
})

check('appendJournal: создаёт файл с шапкой', () => {
  const dir = tempDir()
  const added = appendJournal(dir, 'бой', { title: 'Сделал удар', body: 'Проверено тестом' })
  assert.equal(added.ok, true)
  assert.ok(existsSync(added.path))
  const text = readFileSync(added.path, 'utf8')
  assert.ok(text.includes('# Журнал: бой'))
  assert.ok(text.includes('Сделал удар'))
})

check('appendJournal: свежая запись сверху', () => {
  const dir = tempDir()
  appendJournal(dir, 'бой', { title: 'Первая', date: '2026-12-01' })
  appendJournal(dir, 'бой', { title: 'Вторая', date: '2026-12-02' })
  const read = readJournal(dir, 'бой')
  assert.equal(read.entries.length, 2)
  assert.equal(read.entries[0].title, 'Вторая')
  assert.equal(read.entries[1].title, 'Первая')
})

check('appendJournal: без заголовка отказывает', () => {
  const dir = tempDir()
  const added = appendJournal(dir, 'бой', { title: '   ' })
  assert.equal(added.ok, false)
})

check('appendJournal: пустое тело даёт пометку', () => {
  const dir = tempDir()
  const added = appendJournal(dir, 'бой', { title: 'Коротко' })
  assert.ok(readFileSync(added.path, 'utf8').includes('_без подробностей_'))
})

check('parseJournal: разбирает дату и заголовок', () => {
  const entries = parseJournal('# Журнал\n\n## 2026-12-01 — Сделал удар\n\nПодробности\n')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].date, '2026-12-01')
  assert.equal(entries[0].title, 'Сделал удар')
  assert.equal(entries[0].body, 'Подробности')
})

check('parseJournal: заголовок без даты не ломается', () => {
  const entries = parseJournal('## Просто заголовок\n\nтекст\n')
  assert.equal(entries[0].date, '')
  assert.equal(entries[0].title, 'Просто заголовок')
})

check('listJournals: перечисляет направления', () => {
  const dir = tempDir()
  appendJournal(dir, 'бой', { title: 'А' })
  appendJournal(dir, 'интерфейс', { title: 'Б' })
  const list = listJournals(dir)
  assert.equal(list.length, 2)
  assert.deepEqual(list.map((item) => item.direction).sort(), ['бой', 'интерфейс'])
})

check('listJournals: пустой каталог даёт пустой список', () => {
  assert.deepEqual(listJournals(join(tmp, 'нет-каталога')), [])
})

// ── STATE.md ─────────────────────────────────────────────────────────────────

check('buildState: содержит обязательные разделы', () => {
  const text = buildState({
    plan: parsePlan(SAMPLE_PLAN),
    sprint: sampleSprint(),
    pending: { awaiting: [], closed: [] },
    journals: [],
    stage: 'пре-продакшен',
  })
  for (const section of ['## Этап', '## Что сделано', '## Ждёт решения', '## Заблокировано', '## Следующий шаг']) {
    assert.ok(text.includes(section), `нет раздела ${section}`)
  }
})

check('buildState: показывает закрытые задачи', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('T-01 Каркас'), text)
})

check('buildState: показывает задачи в работе', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('T-02 Формула'))
})

check('buildState: «Что в работе» — единственный раздел про текущую работу', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('## Что в работе'))
  assert.ok(!text.includes('## В работе'), 'двух разделов про одно и то же быть не должно')
  const count = (text.match(/^## Что в работе$/gm) ?? []).length
  assert.equal(count, 1)
})

check('buildState: ручная заметка попадает в «Что в работе»', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
    note: 'Довожу боевое управление',
  })
  assert.ok(text.includes('Довожу боевое управление'))
  assert.ok(text.includes('T-02 Формула'), 'задачи в работе остаются рядом')
})

check('buildState: пустой раздел «Что в работе» помечен', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: { epics: [], blockers: [] },
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('_не указано_'))
})

check('buildState: показывает ждущие решения', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [{ id: 'В-01', question: 'Какой урон' }] },
    journals: [],
  })
  assert.ok(text.includes('В-01'))
  assert.ok(text.includes('DECISIONS-PENDING'))
})

check('buildState: показывает активные блокеры', () => {
  const sprint = sampleSprint()
  sprint.blockers = [{ id: 'B-01', title: 'Нет формулы', blocks: ['T-03'], resolved: false }]
  const text = buildState({ plan: emptyPlan(), sprint, pending: { awaiting: [] }, journals: [] })
  assert.ok(text.includes('B-01'))
})

check('buildState: закрытый блокер не показывается', () => {
  const sprint = sampleSprint()
  sprint.blockers = [{ id: 'B-01', title: 'Старый', blocks: [], resolved: true }]
  const text = buildState({ plan: emptyPlan(), sprint, pending: { awaiting: [] }, journals: [] })
  assert.ok(!text.includes('B-01'))
})

check('buildState: называет следующий шаг', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('T-03 Крит'), 'следующая незакрытая задача')
})

check('buildState: без задач предлагает ждать решения', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: { epics: [], blockers: [] },
    pending: { awaiting: [{ id: 'В-07', question: 'Вопрос' }] },
    journals: [],
  })
  assert.ok(text.includes('Ждать решения: В-07'), text)
})

check('buildState: соблюдает бюджет символов', () => {
  const sprint = { epics: [], blockers: [] }
  for (let i = 0; i < 500; i += 1) {
    sprint.epics.push({
      id: `EP-${i}`,
      title: 'Эпик',
      stories: [
        {
          id: 'ST',
          title: 'Сторис',
          tasks: [{ id: `T-${i}`, title: 'Очень длинное название задачи для проверки бюджета', status: 'done' }],
        },
      ],
    })
  }
  const text = buildState({ plan: emptyPlan(), sprint, pending: { awaiting: [] }, journals: [] })
  assert.ok(text.length <= STATE_BUDGET + 100, `длина ${text.length}`)
})

check('buildState: помечает обрезку', () => {
  const sprint = { epics: [], blockers: [] }
  for (let i = 0; i < 500; i += 1) {
    sprint.epics.push({
      id: `EP-${i}`,
      title: 'Эпик',
      stories: [
        {
          id: 'ST',
          title: 'Сторис',
          tasks: [{ id: `T-${i}`, title: 'Очень длинное название задачи для проверки бюджета', status: 'done' }],
        },
      ],
    })
  }
  const text = buildState({ plan: emptyPlan(), sprint, pending: { awaiting: [] }, journals: [] })
  if (text.length >= STATE_BUDGET - 40) assert.ok(text.includes('обрезано по бюджету'), text.slice(-100))
})

check('buildState: пустой проект не падает', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: { epics: [], blockers: [] },
    pending: { awaiting: [], closed: [] },
    journals: [],
  })
  assert.ok(text.includes('пока ничего не закрыто'))
  assert.ok(text.includes('_нет_'))
})

check('buildState: показывает крупные задачи', () => {
  const text = buildState({
    plan: parsePlan(SAMPLE_PLAN),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [],
  })
  assert.ok(text.includes('PL-01'))
  assert.ok(!text.includes('PL-03'), 'закрытая крупная задача не нужна')
})

check('buildState: считает направления журнала', () => {
  const text = buildState({
    plan: emptyPlan(),
    sprint: sampleSprint(),
    pending: { awaiting: [] },
    journals: [{ direction: 'бой' }, { direction: 'интерфейс' }],
  })
  assert.ok(text.includes('Направлений: 2'))
})

check('writeState: добавляет перевод строки в конце', () => {
  const dir = tempDir()
  const path = join(dir, 'STATE.md')
  writeState(path, 'текст')
  assert.equal(readFileSync(path, 'utf8'), 'текст\n')
})

// ── шаблоны ──────────────────────────────────────────────────────────────────

check('шаблон PLAN.md читается и содержит крупные задачи', () => {
  const read = readPlan(join(ROOT, 'templates', 'docs', 'PLAN.md'))
  assert.equal(read.ok, true)
  assert.ok(read.items.length >= 1)
  assert.ok(read.items[0].id.startsWith('PL-'))
})

check('шаблон sprint.yaml содержит ссылку на крупную задачу', () => {
  const text = readFileSync(join(ROOT, 'templates', 'production', 'sprint.yaml'), 'utf8')
  assert.ok(text.includes('plan: PL-01'), text.slice(0, 600))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
