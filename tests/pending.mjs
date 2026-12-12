/**
 * Тесты отложенных решений.
 *
 * Главное, что проверяется: файл переживает правку руками. Таблица в Markdown
 * хрупкая — сдвинутая колонка или лишний `|` ломают разбор. Здесь на это
 * отдельные проверки, потому что человек правит файл именно руками.
 *
 * Запуск: node tests/pending.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  addPending,
  closePending,
  emptyPending,
  nextId,
  parseTable,
  pendingBrief,
  pendingHeadline,
  readPending,
  renderPending,
} from '../plugin/pending.mjs'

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-era-pending-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

let counter = 0
function tempFile(content) {
  counter += 1
  const dir = join(tmp, `case-${counter}`)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'DECISIONS-PENDING.md')
  if (content !== undefined) writeFileSync(path, content, 'utf8')
  return path
}

const SAMPLE = [
  '# Отложенные решения',
  '',
  '> Шапка файла, она должна сохраняться.',
  '',
  '## Ждут ответа',
  '',
  '| ID | Дата | Вопрос | Варианты | Что зависит |',
  '|---|---|---|---|---|',
  '| В-01 | 2026-12-01 | Какой урон у меча | 10 / 15 | T-03 |',
  '| В-02 | 2026-12-02 | Сколько слотов | 4 / 6 | |',
  '',
  '## Закрытые',
  '',
  '| ID | Дата | Вопрос | Решение |',
  '|---|---|---|---|',
  '| В-00 | 2026-11-01 | Старый вопрос | выбрали А |',
  '',
].join('\n')

// ── разбор таблиц ────────────────────────────────────────────────────────────

check('parseTable: простые строки', () => {
  const items = parseTable(
    ['ID', 'Дата', 'Вопрос'],
    ['| В-01 | 2026-12-01 | Текст |'],
    { id: ['id'], date: ['дата'], question: ['вопрос'] },
  )
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'В-01')
  assert.equal(items[0].question, 'Текст')
})

check('parseTable: лишние колонки игнорируются', () => {
  const items = parseTable(
    ['ID', 'Вопрос', 'Лишнее'],
    ['| В-01 | Текст | мусор |'],
    { id: ['id'], question: ['вопрос'] },
  )
  assert.equal(items[0].question, 'Текст')
  assert.equal(items[0].extra, undefined)
})

check('parseTable: строки без вопроса отбрасываются', () => {
  const items = parseTable(
    ['ID', 'Вопрос'],
    ['| | |', '| В-01 | Текст |'],
    { id: ['id'], question: ['вопрос'] },
  )
  assert.equal(items.length, 1)
})

check('parseTable: вертикальная черта внутри обратных кавычек не режет ячейку', () => {
  const items = parseTable(
    ['ID', 'Вопрос'],
    ['| В-01 | вариант `a|b` |'],
    { id: ['id'], question: ['вопрос'] },
  )
  assert.equal(items[0].question, 'вариант `a|b`')
})

// ── чтение файла ─────────────────────────────────────────────────────────────

check('readPending: отсутствие файла — не ошибка', () => {
  const read = readPending(join(tmp, 'нет-такого.md'))
  assert.equal(read.ok, true)
  assert.deepEqual(read.awaiting, [])
  assert.deepEqual(read.closed, [])
})

check('readPending: читает оба раздела', () => {
  const read = readPending(tempFile(SAMPLE))
  assert.equal(read.ok, true)
  assert.equal(read.awaiting.length, 2)
  assert.equal(read.closed.length, 1)
  assert.equal(read.awaiting[0].id, 'В-01')
  assert.equal(read.awaiting[0].question, 'Какой урон у меча')
  assert.equal(read.closed[0].decision, 'выбрали А')
})

check('readPending: пустой раздел не ломает разбор', () => {
  const path = tempFile('# Отложенные\n\n## Ждут ответа\n\n| ID | Дата | Вопрос | Варианты | Что зависит |\n|---|---|---|---|---|\n| | | | | |\n\n## Закрытые\n\n| ID | Дата | Вопрос | Решение |\n|---|---|---|---|\n| | | | |\n')
  const read = readPending(path)
  assert.equal(read.awaiting.length, 0)
  assert.equal(read.closed.length, 0)
})

check('readPending: записи без ID получают номера', () => {
  const path = tempFile('## Ждут ответа\n\n| Дата | Вопрос |\n|---|---|\n| 2026-12-01 | Первый |\n| 2026-12-02 | Второй |\n')
  const read = readPending(path)
  assert.deepEqual(read.awaiting.map((item) => item.id), ['В-01', 'В-02'])
})

check('readPending: другой порядок колонок не ломает чтение', () => {
  const path = tempFile('## Ждут ответа\n\n| Вопрос | ID | Что зависит |\n|---|---|---|\n| Текст | В-07 | T-01 |\n')
  const read = readPending(path)
  assert.equal(read.awaiting[0].id, 'В-07')
  assert.equal(read.awaiting[0].question, 'Текст')
  assert.equal(read.awaiting[0].depends, 'T-01')
})

check('readPending: файл без разделов даёт пусто, но не падает', () => {
  const read = readPending(tempFile('просто текст без таблиц\n'))
  assert.equal(read.ok, true)
  assert.equal(read.awaiting.length, 0)
})

// ── запись ───────────────────────────────────────────────────────────────────

check('renderPending: сохраняет шапку файла', () => {
  const text = renderPending({ awaiting: [], closed: [] }, SAMPLE)
  assert.ok(text.includes('Шапка файла, она должна сохраняться'), text.slice(0, 200))
})

check('renderPending: не оставляет двойной пустой строки перед заголовком', () => {
  const text = renderPending({ awaiting: [], closed: [] }, SAMPLE)
  assert.ok(!text.includes('\n\n\n'), 'между шапкой и заголовком должна быть одна пустая строка')
})

check('renderPending: ставит оба заголовка', () => {
  const text = renderPending({ awaiting: [], closed: [] }, '')
  assert.ok(text.includes('## Ждут ответа'))
  assert.ok(text.includes('## Закрытые'))
})

check('renderPending: экранирует вертикальную черту в тексте', () => {
  const text = renderPending({
    awaiting: [{ id: 'В-01', date: '2026-12-01', question: 'a|b', options: '', depends: '' }],
    closed: [],
  })
  assert.ok(text.includes('a\\|b'), text)
})

check('круговой обход: запись → чтение совпадает', () => {
  const data = {
    awaiting: [
      { id: 'В-01', date: '2026-12-01', question: 'Вопрос один', options: 'A / B', depends: 'T-01' },
      { id: 'В-02', date: '2026-12-02', question: 'Вопрос два', options: '', depends: '' },
    ],
    closed: [{ id: 'В-00', date: '2026-11-01', question: 'Старый', decision: 'А' }],
  }
  const path = tempFile()
  writeFileSync(path, renderPending(data, ''), 'utf8')
  const read = readPending(path)
  assert.equal(read.awaiting.length, 2)
  assert.equal(read.awaiting[0].question, 'Вопрос один')
  assert.equal(read.awaiting[0].depends, 'T-01')
  assert.equal(read.closed.length, 1)
})

// ── добавление ───────────────────────────────────────────────────────────────

check('addPending: создаёт файл, если его нет', () => {
  const path = tempFile()
  const added = addPending(path, { question: 'Нужен ответ' })
  assert.equal(added.ok, true)
  assert.equal(added.id, 'В-01')
  assert.ok(existsSync(path))
  const read = readPending(path)
  assert.equal(read.awaiting.length, 1)
  assert.equal(read.awaiting[0].question, 'Нужен ответ')
})

check('addPending: проставляет сегодняшнюю дату', () => {
  const path = tempFile()
  addPending(path, { question: 'Вопрос' })
  const read = readPending(path)
  assert.equal(read.awaiting[0].date, new Date().toISOString().slice(0, 10))
})

check('addPending: без вопроса отказывает', () => {
  const added = addPending(tempFile(), { question: '   ' })
  assert.equal(added.ok, false)
  assert.ok(added.reason.includes('вопрос'))
})

check('addPending: нумерует по порядку и не повторяет ID', () => {
  const path = tempFile()
  const first = addPending(path, { question: 'Первый' })
  const second = addPending(path, { question: 'Второй' })
  assert.equal(first.id, 'В-01')
  assert.equal(second.id, 'В-02')
  const read = readPending(path)
  assert.equal(read.awaiting.length, 2)
})

check('addPending: не трогает закрытые', () => {
  const path = tempFile(SAMPLE)
  addPending(path, { question: 'Новый' })
  const read = readPending(path)
  assert.equal(read.closed.length, 1)
  assert.equal(read.closed[0].question, 'Старый вопрос')
})

check('addPending: сохраняет шапку файла', () => {
  const path = tempFile(SAMPLE)
  addPending(path, { question: 'Новый' })
  assert.ok(readFileSync(path, 'utf8').includes('Шапка файла'))
})

// ── закрытие ─────────────────────────────────────────────────────────────────

check('closePending: переносит в закрытые с решением', () => {
  const path = tempFile(SAMPLE)
  const closed = closePending(path, 'В-01', 'выбрали 15')
  assert.equal(closed.ok, true)
  const read = readPending(path)
  assert.equal(read.awaiting.length, 1)
  assert.equal(read.closed.length, 2)
  const item = read.closed.find((entry) => entry.id === 'В-01')
  assert.equal(item.decision, 'выбрали 15')
})

check('closePending: без решения ставит «решено»', () => {
  const path = tempFile(SAMPLE)
  closePending(path, 'В-01', '')
  const read = readPending(path)
  assert.equal(read.closed.find((entry) => entry.id === 'В-01').decision, 'решено')
})

check('closePending: неизвестный ID отказывает и перечисляет открытые', () => {
  const path = tempFile(SAMPLE)
  const closed = closePending(path, 'В-99', 'что-то')
  assert.equal(closed.ok, false)
  assert.ok(closed.reason.includes('В-01'), closed.reason)
})

check('closePending: без ID отказывает', () => {
  assert.equal(closePending(tempFile(SAMPLE), '', 'x').ok, false)
})

check('closePending: не меняет файл при отказе', () => {
  const path = tempFile(SAMPLE)
  const before = readFileSync(path, 'utf8')
  closePending(path, 'В-99', 'x')
  assert.equal(readFileSync(path, 'utf8'), before)
})

// ── сводка ───────────────────────────────────────────────────────────────────

check('pendingBrief: пусто — пустая строка', () => {
  assert.equal(pendingBrief(emptyPending()), '')
})

check('pendingBrief: называет число и вопросы', () => {
  const brief = pendingBrief(readPending(tempFile(SAMPLE)))
  assert.ok(brief.includes('Ждут решения: 2'), brief)
  assert.ok(brief.includes('В-01'))
  assert.ok(brief.includes('T-03'))
})

check('pendingBrief: ограничивает число строк', () => {
  const data = {
    awaiting: Array.from({ length: 9 }, (_, i) => ({
      id: `В-0${i + 1}`,
      date: '2026-12-01',
      question: `Вопрос ${i + 1}`,
      options: '',
      depends: '',
    })),
    closed: [],
  }
  const brief = pendingBrief(data, 3)
  assert.ok(brief.includes('… и ещё 6'), brief)
})

check('pendingHeadline: одна строка с ID', () => {
  const headline = pendingHeadline(readPending(tempFile(SAMPLE)))
  assert.ok(headline.includes('В-01'), headline)
  assert.ok(!headline.includes('\n'), 'строка должна быть одна')
})

check('pendingHeadline: пусто, когда ждать нечего', () => {
  assert.equal(pendingHeadline(emptyPending()), '')
})

// ── ID ───────────────────────────────────────────────────────────────────────

check('nextId: пропускает занятые номера', () => {
  assert.equal(nextId([], []), 'В-01')
  assert.equal(nextId([{ id: 'В-01' }], []), 'В-02')
  assert.equal(nextId([{ id: 'В-01' }], [{ id: 'В-02' }]), 'В-03')
})

check('nextId: игнорирует посторонние ID', () => {
  assert.equal(nextId([{ id: 'B-01' }, { id: 'другое' }], []), 'В-01')
})

// ── шаблон ───────────────────────────────────────────────────────────────────

check('шаблон читается и содержит обе таблицы', () => {
  const read = readPending(join(ROOT, 'templates', 'docs', 'DECISIONS-PENDING.md'))
  assert.equal(read.ok, true)
  assert.equal(read.awaiting.length, 0, 'в шаблоне не должно быть готовых записей')
  const text = readFileSync(join(ROOT, 'templates', 'docs', 'DECISIONS-PENDING.md'), 'utf8')
  assert.ok(text.includes('| ID | Дата | Вопрос |'))
  assert.ok(text.includes('/pending close'))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
