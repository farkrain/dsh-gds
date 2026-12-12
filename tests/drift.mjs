/**
 * Тесты контроля расхождений: четыре типа.
 *
 * Каждый тип проверяется в обе стороны: находка появляется, когда файлы
 * расходятся, и исчезает, когда сходятся. Односторонний тест («нашлось»)
 * пропустил бы ложные срабатывания, а именно они убивают доверие к проверке.
 *
 * Запуск: node tests/drift.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DRIFT_KINDS,
  KIND_TITLES,
  checkDocCode,
  checkDrift,
  checkIndexFragments,
  checkPlanSprint,
  checkSprintState,
  checkStatusEvidence,
  driftReport,
} from '../plugin/drift.mjs'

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-drift-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

let counter = 0
function tempDir() {
  counter += 1
  const dir = join(tmp, `case-${counter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

function plan(items) {
  return { ok: true, items }
}

function sprint(epics) {
  return { epics, blockers: [], log: [] }
}

function epic(id, planRef, tasks) {
  return {
    id,
    title: `Эпик ${id}`,
    plan: planRef,
    status: 'active',
    stories: [{ id: 'ST-01', title: 'Сторис', status: 'active', tasks }],
  }
}

function task(id, status, title) {
  return { id, title: title ?? `Задача ${id}`, status, depends_on: [] }
}

// ── 1. план ↔ спринт ─────────────────────────────────────────────────────────

check('plan-sprint: связанные план и спринт чисты', () => {
  const findings = checkPlanSprint(
    plan([{ id: 'PL-01', title: 'Бой', status: 'active' }]),
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'todo')])]),
  )
  assert.deepEqual(findings, [])
})

check('plan-sprint: ссылка на неизвестную крупную задачу — ошибка', () => {
  const findings = checkPlanSprint(
    plan([{ id: 'PL-01', title: 'Бой', status: 'active' }]),
    sprint([epic('EP-01', 'PL-99', [task('T-01', 'todo')])]),
  )
  const unknown = findings.find((item) => item.message.includes('PL-99'))
  assert.ok(unknown !== undefined, JSON.stringify(findings))
  assert.equal(unknown.level, 'error')
  assert.equal(unknown.kind, 'plan-sprint')
  // Плюс PL-01 осталась без эпиков — это отдельная находка, и она верна.
  assert.ok(findings.some((item) => item.where === 'PL-01'))
})

check('plan-sprint: активная задача без эпиков — ошибка', () => {
  const findings = checkPlanSprint(
    plan([{ id: 'PL-01', title: 'Бой', status: 'active' }]),
    sprint([]),
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'error')
})

check('plan-sprint: запланированная задача без эпиков — предупреждение', () => {
  const findings = checkPlanSprint(
    plan([{ id: 'PL-01', title: 'Бой', status: 'planned' }]),
    sprint([]),
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
})

check('plan-sprint: закрытая крупная задача без эпиков не считается', () => {
  const findings = checkPlanSprint(plan([{ id: 'PL-01', title: 'Бой', status: 'done' }]), sprint([]))
  assert.deepEqual(findings, [])
})

check('plan-sprint: эпик без ссылки — предупреждение', () => {
  const findings = checkPlanSprint(plan([]), sprint([epic('EP-01', '', [task('T-01', 'todo')])]))
  assert.ok(findings.some((item) => item.level === 'warning' && item.where === 'EP-01'))
})

// ── 2. спринт ↔ STATE ────────────────────────────────────────────────────────

check('sprint-state: согласованная страница чиста', () => {
  const text = '## Что сделано\n\n- T-01 Задача\n\n## Следующий шаг\n\nT-02 Задача\n'
  const findings = checkSprintState(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'done'), task('T-02', 'todo')])]),
    text,
  )
  assert.deepEqual(findings, [])
})

check('sprint-state: отсутствие STATE — предупреждение', () => {
  const findings = checkSprintState(sprint([]), '')
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
})

check('sprint-state: STATE упоминает несуществующую задачу — ошибка', () => {
  const findings = checkSprintState(sprint([]), '## Что сделано\n\n- T-99 Задача\n')
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'error')
  assert.ok(findings[0].message.includes('T-99'))
})

check('sprint-state: следующий шаг на закрытую задачу — ошибка', () => {
  const findings = checkSprintState(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'done')])]),
    '## Следующий шаг\n\nT-01 Задача\n',
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'error')
  assert.ok(findings[0].message.includes('закрытую'))
})

check('sprint-state: задача в работе не попала в STATE — предупреждение', () => {
  const findings = checkSprintState(
    sprint([epic('EP-01', 'PL-01', [task('T-05', 'doing')])]),
    '## Что сделано\n\n_пусто_\n',
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
  assert.ok(findings[0].message.includes('T-05'))
})

check('sprint-state: ID крупных задач и вопросов не считаются задачами', () => {
  const text = '## Крупные задачи\n\n- PL-01 Бой\n\n## Ждёт решения\n\n- В-01 Вопрос\n'
  const findings = checkSprintState(sprint([]), text)
  assert.deepEqual(findings, [])
})

check('sprint-state: эпики и сторис в тексте не ломают проверку', () => {
  const text = '## Все\n\nEP-01 Эпик, ST-01 Сторис\n'
  const findings = checkSprintState(sprint([]), text)
  assert.deepEqual(findings, [])
})

// ── 3. индекс ↔ фрагменты ────────────────────────────────────────────────────

const INDEX_OK = [
  '# Индекс',
  '',
  '## Системы',
  '',
  '| ID | Название | Файл | Статус |',
  '|---|---|---|---|',
  '| SYS-A | A | systems/a.md | actual |',
  '| SYS-B | B | systems/b.md | actual |',
  '',
].join('\n')

check('index-fragments: согласованный индекс чист', () => {
  const findings = checkIndexFragments('/gdd', INDEX_OK, () => ['systems/a.md', 'systems/b.md'])
  assert.deepEqual(findings, [])
})

check('index-fragments: нет индекса — предупреждение', () => {
  const findings = checkIndexFragments('/gdd', '', () => [])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
})

check('index-fragments: индекс указывает на отсутствующий файл — ошибка', () => {
  const findings = checkIndexFragments('/gdd', INDEX_OK, () => ['systems/a.md'])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'error')
  assert.ok(findings[0].message.includes('systems/b.md'))
})

check('index-fragments: фрагмент вне индекса — предупреждение', () => {
  const findings = checkIndexFragments('/gdd', INDEX_OK, () => [
    'systems/a.md',
    'systems/b.md',
    'systems/c.md',
  ])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
  assert.ok(findings[0].message.includes('systems/c.md'))
})

check('index-fragments: обещанное число систем не сходится — ошибка', () => {
  const text = `${INDEX_OK}\nВсего 5 систем.\n`
  const findings = checkIndexFragments('/gdd', text, () => ['systems/a.md', 'systems/b.md'])
  assert.ok(
    findings.some((item) => item.level === 'error' && item.message.includes('систем: 5')),
    JSON.stringify(findings),
  )
})

check('index-fragments: обещанное число совпало — ошибки нет', () => {
  const text = `${INDEX_OK}\nВсего 2 систем.\n`
  const findings = checkIndexFragments('/gdd', text, () => ['systems/a.md', 'systems/b.md'])
  assert.deepEqual(findings, [])
})

check('index-fragments: обещанное число фрагментов проверяется', () => {
  const text = `${INDEX_OK}\n7 фрагментов.\n`
  const findings = checkIndexFragments('/gdd', text, () => ['systems/a.md', 'systems/b.md'])
  assert.ok(
    findings.some((item) => item.message.includes('фрагментов: 7')),
    JSON.stringify(findings),
  )
})

// ── 4. документ ↔ код ────────────────────────────────────────────────────────

check('doc-code: существующий файл не даёт находок', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: actual\n---\nФайл: `src/combat.gd`\n' }],
    () => true,
  )
  assert.deepEqual(findings, [])
})

check('doc-code: отсутствующий файл — ошибка', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: actual\n---\nФайл: `src/combat.gd`\n' }],
    () => false,
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'error')
  assert.equal(findings[0].kind, 'doc-code')
  assert.ok(findings[0].message.includes('src/combat.gd'))
})

check('doc-code: черновик не проверяется', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: draft\n---\nФайл: `src/combat.gd`\n' }],
    () => false,
  )
  assert.deepEqual(findings, [], 'черновик может описывать то, чего ещё нет')
})

check('doc-code: пути без расширения кода игнорируются', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: actual\n---\nСм. `design/gdd/lore/mir.md`\n' }],
    () => false,
  )
  assert.deepEqual(findings, [])
})

check('doc-code: путь без слэша игнорируется', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: actual\n---\nФайл: `combat.gd`\n' }],
    () => false,
  )
  assert.deepEqual(findings, [])
})

check('doc-code: путь с пробелом не считается путём', () => {
  const findings = checkDocCode(
    '/проект',
    [{ file: 'systems/a.md', text: '---\nstatus: actual\n---\nНе путь: `src/файл боя.gd`\n' }],
    () => false,
  )
  assert.deepEqual(findings, [])
})

check('doc-code: разные расширения кода проверяются', () => {
  const text = '---\nstatus: actual\n---\n`a/b.gd` `a/b.tscn` `a/b.cs` `a/b.py`\n'
  const findings = checkDocCode('/проект', [{ file: 'x.md', text }], () => false)
  assert.equal(findings.length, 4, JSON.stringify(findings))
})

check('doc-code: пустой список фрагментов не падает', () => {
  assert.deepEqual(checkDocCode('/проект', [], () => false), [])
  assert.deepEqual(checkDocCode('/проект', undefined, () => false), [])
})

// ── 5. статус ↔ доказательство ───────────────────────────────────────────────

check('status-evidence: закрытая задача с записью в журнале чиста', () => {
  const findings = checkStatusEvidence(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'done')])]),
    [{ title: 'Сделал T-01', body: 'проверено' }],
    true,
  )
  assert.deepEqual(findings, [])
})

check('status-evidence: закрытая задача без записи — предупреждение', () => {
  const findings = checkStatusEvidence(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'done')])]),
    [{ title: 'Другое', body: 'ничего' }],
    true,
  )
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
  assert.ok(findings[0].message.includes('T-01'))
})

check('status-evidence: без журнала — предупреждение', () => {
  const findings = checkStatusEvidence(sprint([]), [], false)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].level, 'warning')
})

check('status-evidence: незакрытые задачи не проверяются', () => {
  const findings = checkStatusEvidence(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'todo'), task('T-02', 'doing')])]),
    [],
    true,
  )
  assert.deepEqual(findings, [])
})

check('status-evidence: ID ищется целым словом', () => {
  const findings = checkStatusEvidence(
    sprint([epic('EP-01', 'PL-01', [task('T-01', 'done')])]),
    [{ title: 'Сделал T-010 и T-01x', body: '' }],
    true,
  )
  assert.equal(findings.length, 1, 'T-010 не должен засчитываться за T-01')
})

// ── общий прогон ─────────────────────────────────────────────────────────────

check('checkDrift: чисто, когда всё сходится', () => {
  const result = checkDrift({
    plan: plan([{ id: 'PL-01', title: 'Бой', status: 'active' }]),
    sprint: sprint([epic('EP-01', 'PL-01', [task('T-01', 'done')])]),
    stateText: '## Что сделано\n\n- T-01 Задача\n\n## Следующий шаг\n\n_всё_\n',
    journalEntries: [{ title: 'T-01 готова', body: '' }],
    journalAvailable: true,
  })
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.errors, 0)
})

check('checkDrift: ошибка делает результат не ok', () => {
  const result = checkDrift({
    plan: plan([]),
    sprint: sprint([epic('EP-01', 'PL-99', [task('T-01', 'todo')])]),
    stateText: '## Что сделано\n\n_пусто_\n',
    journalEntries: [],
    journalAvailable: true,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors > 0)
})

check('checkDrift: только предупреждения — ok остаётся true', () => {
  const result = checkDrift({
    plan: plan([]),
    sprint: sprint([]),
    stateText: '',
    journalEntries: [],
    journalAvailable: false,
  })
  assert.equal(result.ok, true, 'предупреждения не должны блокировать')
  assert.ok(result.warnings > 0)
})

check('checkDrift: byKind считает по типам', () => {
  const result = checkDrift({
    plan: plan([]),
    sprint: sprint([epic('EP-01', 'PL-99', [task('T-01', 'done')])]),
    stateText: '',
    journalEntries: [],
    journalAvailable: true,
  })
  assert.ok(result.byKind['plan-sprint'] > 0)
  assert.ok(result.byKind['sprint-state'] > 0)
  assert.ok(result.byKind['status-evidence'] > 0)
  assert.equal(typeof result.byKind['index-fragments'], 'number')
})

check('checkDrift: без индекса и журнала эти типы не проверяются', () => {
  const result = checkDrift({
    plan: plan([]),
    sprint: sprint([]),
    stateText: '## Что сделано\n\n_пусто_\n',
  })
  assert.equal(result.byKind['index-fragments'], 0)
  assert.equal(result.byKind['status-evidence'], 0)
})

check('все типы объявлены', () => {
  assert.deepEqual(DRIFT_KINDS, [
    'plan-sprint',
    'sprint-state',
    'index-fragments',
    'doc-code',
    'status-evidence',
  ])
  for (const kind of DRIFT_KINDS) assert.ok(KIND_TITLES[kind], `нет названия для ${kind}`)
})

// ── отчёт ────────────────────────────────────────────────────────────────────

check('driftReport: чисто — одна строка', () => {
  const text = driftReport({ findings: [], errors: 0, warnings: 0 })
  assert.equal(text, 'Расхождений не найдено.')
})

check('driftReport: группирует по типам и считает итог', () => {
  const result = checkDrift({
    plan: plan([]),
    sprint: sprint([epic('EP-01', 'PL-99', [task('T-01', 'done')])]),
    stateText: '',
    journalEntries: [],
    journalAvailable: true,
  })
  const text = driftReport(result)
  assert.ok(text.includes('план ↔ спринт'), text)
  assert.ok(text.includes('спринт ↔ STATE'), text)
  assert.ok(text.includes('Ошибок:'), text)
})

check('driftReport: помечает уровни', () => {
  const text = driftReport({
    findings: [
      { level: 'error', kind: 'plan-sprint', message: 'беда', where: 'EP-01' },
      { level: 'warning', kind: 'sprint-state', message: 'мелочь', where: 'STATE.md' },
    ],
    errors: 1,
    warnings: 1,
  })
  assert.ok(text.includes('ОШИБКА'))
  assert.ok(text.includes('предупр'))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
