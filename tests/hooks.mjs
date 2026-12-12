/**
 * Тесты замены мёртвых хуков DSGS (ТЗ §10.1).
 *
 * Хуки прежнего каркаса не работали вовсе: моста `@deepseek-ai/dsh-hooks-claude-code`
 * нет ни в профиле, ни в приложении, поэтому 15 объявленных хуков никогда не
 * срабатывали. Здесь проверяется то, что их заменяет — и проверяется по
 * поведению, а не по наличию функции: «сводка собирается» и «сводка попадает
 * в промт» — разные утверждения.
 *
 * Запуск: node tests/hooks.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { briefState, sectionLines } from '../plugin/memory.mjs'
import { detectGaps } from '../plugin/scan.mjs'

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
function tempDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `era-hooks-${label}-`))
  dirs.push(dir)
  return dir
}

function cleanup() {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}

/** Готовый STATE.md, как его собирает buildState на живом проекте. */
const STATE = [
  '# Где мы сейчас',
  '',
  '> Собирается автоматически. Руками правится только «Что в работе».',
  '',
  '## Этап',
  '',
  'продакшен',
  '',
  '## Что в работе',
  '',
  'Доделываю выкладку.',
  '',
  '## Что сделано',
  '',
  '- T-1 Каталог схем и модель в БД',
  '- T-2 Чистые формулы крафта',
  '- T-3 Контракт очереди изучения',
  '- T-4 Сквозной путь «изучение схемы»',
  '- T-5 Экран лаборатории: каталог схем',
  '- T-6 Очередь мастерской: таймер и отмена',
  '- T-7 Подсказки в бою: цена и наличие',
  '- T-8 Таймер хода: серверное время на клиенте',
  '',
  '## Ждёт решения',
  '',
  'Открытых вопросов: 2 — см. `docs/DECISIONS-PENDING.md`',
  '- Q-1 Как назвать кнопку отмены',
  '- Q-2 Нужен ли патчноут',
  '',
  '## Заблокировано',
  '',
  '- ждём сервер',
  '',
  '## Крупные задачи',
  '',
  '- [active] PL-01 Производственный цикл крафта и экономики',
  '- [planned] PL-02 Боевые таймеры вне боя',
  '',
  '## Следующий шаг',
  '',
  'Собрать сборку',
  '',
  '## Журнал',
  '',
  'Направлений: 4 — `.agents/journal/`',
  '',
].join('\n')

// ── sectionLines ────────────────────────────────────────────────────────────

check('sectionLines: достаёт строки раздела', () => {
  assert.deepEqual(sectionLines(STATE, 'Этап'), ['продакшен'])
  assert.deepEqual(sectionLines(STATE, 'Следующий шаг'), ['Собрать сборку'])
})

check('sectionLines: многострочный раздел целиком', () => {
  const text = '## Раздел\n\nстрока один\nстрока два\n\n## Другой\n\nпрочее\n'
  assert.deepEqual(sectionLines(text, 'Раздел'), ['строка один', 'строка два'])
})

check('sectionLines: заглушки не считаются содержимым', () => {
  // «_нет_» — это не факт о проекте, а отсутствие факта. В сводку ему нельзя:
  // «Заблокировано: _нет_» читается как утверждение.
  const text = '## Заблокировано\n\n_нет_\n\n## Дальше\n'
  assert.deepEqual(sectionLines(text, 'Заблокировано'), [])
})

check('sectionLines: нет раздела — пустой список', () => {
  assert.deepEqual(sectionLines(STATE, 'Нет такого'), [])
  assert.deepEqual(sectionLines('', 'Этап'), [])
})

check('sectionLines: заголовок ищется как раздел, а не подстрока', () => {
  // `## Этап` не должен совпасть с `## Этапы работы`.
  const text = '## Этапы работы\n\nне то\n'
  assert.deepEqual(sectionLines(text, 'Этап'), [])
})

// ── briefState ──────────────────────────────────────────────────────────────

check('briefState: собирает сводку из готовых разделов', () => {
  const lines = briefState(STATE)
  assert.ok(lines.some((line) => line.includes('продакшен')), lines.join(' | '))
  assert.ok(lines.some((line) => line.includes('Доделываю выкладку')), lines.join(' | '))
  assert.ok(lines.some((line) => line.includes('Собрать сборку')), lines.join(' | '))
})

check('briefState: пустой файл даёт пустую сводку, а не заглушку', () => {
  assert.deepEqual(briefState(''), [])
  assert.deepEqual(briefState('   \n\n  '), [])
})

check('briefState: сводка короче страницы в разы', () => {
  // Смысл замены: 4000 символов STATE.md на каждый запрос — шестая часть
  // бюджета §19. Сводка должна стоить на порядок меньше.
  const brief = briefState(STATE).join('\n')
  assert.ok(brief.length < 600, `сводка ${brief.length} символов — слишком длинная`)
  assert.ok(brief.length < STATE.length / 2, 'сводка не короче половины файла — незачем')
})

check('briefState: не пересказывает «что сделано»', () => {
  // История — самое дорогое и самое бесполезное для входа в курс: агент
  // читает её в STATE.md, если нужно. В сводке ей места нет.
  const lines = briefState(STATE)
  assert.ok(!lines.some((line) => line.includes('Каталог схем')), lines.join(' | '))
})

check('briefState: в «Ждёт решения» попадает вопрос, а не счётчик', () => {
  // Первая строка раздела — «Открытых вопросов: 2». Она говорит, сколько,
  // а не о чём; в сводке от неё нет пользы.
  const lines = briefState(STATE)
  const pending = lines.find((line) => line.startsWith('Ждёт решения:'))
  assert.ok(pending !== undefined, lines.join(' | '))
  assert.ok(!pending.includes('Открытых вопросов'), `в сводке счётчик: ${pending}`)
  assert.ok(pending.includes('Q-1'), `в сводке нет вопроса: ${pending}`)
})

check('briefState: маркер списка снимается', () => {
  // «Заблокировано: - ждём сервер» читается как опечатка.
  const lines = briefState(STATE)
  const blocked = lines.find((line) => line.startsWith('Заблокировано:'))
  assert.ok(blocked !== undefined, lines.join(' | '))
  assert.ok(!blocked.includes(': -'), `маркер списка остался: ${blocked}`)
  assert.ok(blocked.includes('ждём сервер'), blocked)
})

check('briefState: бюджет по символам соблюдается', () => {
  const lines = briefState(STATE, { maxChars: 40 })
  const total = lines.join('\n').length
  assert.ok(total <= 40, `${total} символов при пределе 40`)
})

check('briefState: файл без разделов не даёт мусора', () => {
  assert.deepEqual(briefState('# Просто заголовок\n\nтекст\n'), [])
})

// ── detectGaps ──────────────────────────────────────────────────────────────

check('detectGaps: находит отсутствующие файлы', () => {
  const dir = tempDir('gaps-empty')
  const gaps = detectGaps(dir)
  const files = gaps.map((item) => item.file)
  assert.ok(files.includes('STATE.md'))
  assert.ok(files.includes('docs/PLAN.md'))
  assert.ok(files.includes('production/sprint.yaml'))
  assert.ok(files.includes('design/gdd/INDEX.md'))
})

check('detectGaps: существующие файлы не попадают в список', () => {
  const dir = tempDir('gaps-some')
  writeFileSync(join(dir, 'STATE.md'), '# Где мы\n', 'utf8')
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs/PLAN.md'), '# План\n', 'utf8')

  const files = detectGaps(dir).map((item) => item.file)
  assert.ok(!files.includes('STATE.md'), 'STATE.md есть — не пробел')
  assert.ok(!files.includes('docs/PLAN.md'), 'PLAN.md есть — не пробел')
  assert.ok(files.includes('production/sprint.yaml'), 'спринта нет — пробел')
})

check('detectGaps: полный проект не даёт пробелов', () => {
  const dir = tempDir('gaps-full')
  mkdirSync(join(dir, 'docs'), { recursive: true })
  mkdirSync(join(dir, 'production'), { recursive: true })
  mkdirSync(join(dir, 'design/gdd'), { recursive: true })
  writeFileSync(join(dir, 'STATE.md'), '# Где мы\n', 'utf8')
  writeFileSync(join(dir, 'docs/PLAN.md'), '# План\n', 'utf8')
  writeFileSync(join(dir, 'docs/DECISIONS-PENDING.md'), '# Вопросы\n', 'utf8')
  writeFileSync(join(dir, 'production/sprint.yaml'), 'epics: []\n', 'utf8')
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '# Индекс\n', 'utf8')

  assert.deepEqual(detectGaps(dir), [])
})

check('detectGaps: у каждого пробела есть объяснение, зачем файл', () => {
  const dir = tempDir('gaps-why')
  for (const gap of detectGaps(dir)) {
    assert.ok(typeof gap.why === 'string' && gap.why.length > 20, `у ${gap.file} нет объяснения`)
    assert.ok(typeof gap.title === 'string' && gap.title.length > 3, `у ${gap.file} нет названия`)
  }
})

check('detectGaps: пути берутся из конфигурации, а не угадываются', () => {
  // Проект может держать план в другом месте; тогда проверять надо его.
  const dir = tempDir('gaps-config')
  mkdirSync(join(dir, 'my'), { recursive: true })
  writeFileSync(join(dir, 'my/state.md'), '# Где мы\n', 'utf8')

  const config = { memory: { plan: 'my/plan.md', state: 'my/state.md' } }
  const files = detectGaps(dir, config).map((item) => item.file)
  assert.ok(!files.includes('my/state.md'), 'файл из конфигурации есть — не пробел')
  assert.ok(files.includes('my/plan.md'), 'файла из конфигурации нет — пробел')
})

check('detectGaps: не обходит проект — только проверяет наличие', () => {
  // Обход 22 тысяч файлов на старте сессии — секунды ожидания ради пяти
  // строк. Проверка наличия стоит микрометры. Это утверждение о поведении:
  // функция обязана быть быстрой на большом каталоге.
  const dir = tempDir('gaps-big')
  for (let i = 0; i < 300; i += 1) {
    mkdirSync(join(dir, `d${i}`), { recursive: true })
    writeFileSync(join(dir, `d${i}/f.txt`), 'x\n', 'utf8')
  }
  const started = Date.now()
  detectGaps(dir)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 200, `${elapsed} мс — похоже, функция обходит каталог`)
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
