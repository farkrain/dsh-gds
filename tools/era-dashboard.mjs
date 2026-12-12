/**
 * Снимок состояния в один офлайн-HTML: `production/dashboard.html`.
 *
 * ЗАЧЕМ, ЕСЛИ ЕСТЬ СТРАНИЦА НАСТРОЕК. Страница живёт в GUI и требует
 * запущенного DSH. Этот файл открывается сам по себе — его можно переслать,
 * открыть на другой машине, положить в архив рядом с релизом. Это не второй
 * источник данных: числа берутся из того же `snapshot()`, что и у страницы.
 * Второй расчёт тех же чисел разошёлся бы с первым через неделю.
 *
 * Чего здесь нет намеренно: графиков активности по git. Прежний скилл DSGS
 * строил их из 51 КБ скриптов, читающих формат `production/epics/*.md`.
 * Мы от этого формата уходим; переносить его рендерер — значит тащить
 * вторую правду о проекте.
 *
 * Запуск:
 *   node tools/era-dashboard.mjs --target <каталог> [--out <файл>]
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { normalizeConfig } from '../plugin/config.mjs'
import { snapshot } from '../plugin/dashboard.mjs'
import { readDenialJournal } from '../plugin/page.mjs'
import { stateFile } from '../plugin/state.mjs'

/** Экранирование: HTML собирается строками, и `<` в тексте проекта его сломает. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Пара «подпись — значение» строкой таблицы. */
function row(label, value) {
  return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`
}

/**
 * Собирает HTML из готового снимка.
 *
 * Функция отделена от записи файла: тест проверяет разметку, не создавая
 * файлов, а `--check` печатает размер без записи.
 */
export function renderDashboard(data, options = {}) {
  const title = options.title ?? 'Состояние проекта'
  const stamp = options.stamp ?? new Date().toISOString().slice(0, 16).replace('T', ' ')
  const overview = data?.overview ?? {}
  const sprint = overview.sprint

  const sections = []

  // ── Обзор ────────────────────────────────────────────────────────────────
  const summary = []
  if (overview.stage !== undefined && overview.stage !== '') summary.push(row('Этап', overview.stage))
  if (sprint !== null && sprint !== undefined) {
    summary.push(row('Задач в спринте', String(sprint.tasks)))
    summary.push(row('Закрыто', `${sprint.done} из ${sprint.tasks} (${sprint.percent}%)`))
    summary.push(row('В работе', String(sprint.doing)))
    summary.push(row('Ждут', String(sprint.todo)))
    if (sprint.blocked > 0) summary.push(row('Заблокировано', String(sprint.blocked)))
    if (sprint.next !== null && sprint.next !== undefined) {
      summary.push(row('Следующая задача', `${sprint.next.id ?? ''} ${sprint.next.title ?? ''}`.trim()))
    }
  }
  sections.push(
    `<section><h2>Обзор</h2>${summary.length === 0 ? '<p class="muted">Данных нет.</p>' : `<table>${summary.join('')}</table>`}</section>`,
  )

  // ── Готово к работе ──────────────────────────────────────────────────────
  const ready = sprint?.ready ?? []
  if (ready.length > 0) {
    const items = ready.map((task) => `<li>${escapeHtml(`${task.id ?? ''} ${task.title ?? ''}`.trim())}</li>`)
    sections.push(
      `<section><h2>Готово к работе${sprint.readyTotal > ready.length ? ` (${sprint.readyTotal})` : ''}</h2><ul>${items.join('')}</ul></section>`,
    )
  }

  // ── Ждёт решения ─────────────────────────────────────────────────────────
  const pending = overview.pending ?? []
  if (pending.length > 0) {
    const items = pending.map(
      (item) => `<li>${escapeHtml(item.id ?? '')} ${escapeHtml(item.question ?? '')}</li>`,
    )
    sections.push(`<section><h2>Ждёт решения (${pending.length})</h2><ul>${items.join('')}</ul></section>`)
  }

  // ── Заблокировано ────────────────────────────────────────────────────────
  const blockers = overview.blockers ?? []
  if (blockers.length > 0) {
    const items = blockers.map(
      (item) => `<li>${escapeHtml(item.id ?? '')} ${escapeHtml(item.title ?? '')}</li>`,
    )
    sections.push(`<section><h2>Заблокировано (${blockers.length})</h2><ul>${items.join('')}</ul></section>`)
  }

  // ── Расхождения ──────────────────────────────────────────────────────────
  const drift = overview.drift
  if (drift !== null && drift !== undefined) {
    const body =
      drift.ok === true
        ? '<p class="ok">Расхождений нет.</p>'
        : `<p class="warn">Ошибок: ${escapeHtml(drift.errors)}; предупреждений: ${escapeHtml(drift.warnings)}.</p><ul>${(drift.findings ?? [])
            .slice(0, 10)
            .map((item) => `<li>${escapeHtml(item.where ?? '')}: ${escapeHtml(item.message ?? '')}</li>`)
            .join('')}</ul>`
    sections.push(`<section><h2>Расхождения</h2>${body}</section>`)
  }

  // ── Чего не хватает ──────────────────────────────────────────────────────
  const gaps = overview.gaps ?? []
  if (gaps.length > 0) {
    const items = gaps.map(
      (gap) =>
        `<li><strong>${escapeHtml(gap.title ?? gap.file ?? '')}</strong><br><code>${escapeHtml(gap.file ?? '')}</code><br><span class="muted">${escapeHtml(gap.why ?? '')}</span></li>`,
    )
    sections.push(`<section><h2>Чего не хватает (${gaps.length})</h2><ul>${items.join('')}</ul></section>`)
  }

  // ── Проблемы чтения ──────────────────────────────────────────────────────
  const problems = overview.problems ?? []
  if (problems.length > 0) {
    sections.push(
      `<section><h2>Проект не прочитан</h2><ul>${problems.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></section>`,
    )
  }

  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 52rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  h2 { font-size: 1.05rem; margin-top: 1.75rem; border-bottom: 1px solid rgba(128,128,128,.35); padding-bottom: .25rem; }
  table { border-collapse: collapse; width: 100%; }
  th { text-align: left; font-weight: 500; opacity: .7; padding: .2rem 1rem .2rem 0; white-space: nowrap; vertical-align: top; }
  td { padding: .2rem 0; }
  ul { padding-left: 1.25rem; }
  li { margin: .3rem 0; }
  code { font-size: .9em; opacity: .8; }
  .muted { opacity: .65; }
  .ok { color: #2f7d32; }
  .warn { color: #a15c00; }
  .stamp { opacity: .55; font-size: .85rem; }
  @media (prefers-color-scheme: dark) { .ok { color: #7bc47f; } .warn { color: #e0a458; } }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p class="stamp">Собрано ${escapeHtml(stamp)} · источник: production/sprint.yaml, STATE.md, план и журнал</p>
${sections.join('\n')}
</body>
</html>
`
}

/** Читает состояние проекта и возвращает снимок. */
export async function collectDashboard(target) {
  const cfg = normalizeConfig({})
  const ctx = { cwd: target, cfg }
  const journal = readDenialJournal(stateFile('guard-denials.json'))
  return snapshot(ctx, {
    journal,
    server: { up: false, model: '', context: 0, error: 'не проверялся: офлайн-снимок' },
  })
}

function parseArgs(argv) {
  const out = { target: '', out: '', check: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--target' || arg === '-Target') {
      out.target = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg.startsWith('--target=')) {
      out.target = arg.slice('--target='.length)
      continue
    }
    if (arg === '--out' || arg === '-Out') {
      out.out = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg.startsWith('--out=')) {
      out.out = arg.slice('--out='.length)
      continue
    }
    if (arg === '--check' || arg === '-Check') out.check = true
  }
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.target === '') {
    console.error('Не указан каталог: node tools/era-dashboard.mjs --target <каталог> [--out <файл>]')
    return 2
  }

  const target = resolve(args.target)
  const data = await collectDashboard(target)
  const html = renderDashboard(data)
  const outPath = args.out === '' ? resolve(target, 'production', 'dashboard.html') : resolve(args.out)

  if (args.check) {
    console.log(`Проверка без записи. Каталог: ${target}`)
    console.log(`Будет записано: ${outPath} (${html.length} символов)`)
    return 0
  }

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, html, 'utf8')

  const sprint = data.overview.sprint
  const progress =
    sprint === null || sprint === undefined
      ? 'плана работ нет'
      : `${sprint.done}/${sprint.tasks} задач, ${sprint.percent}%`
  console.log(`Записано: ${outPath} (${html.length} символов)`)
  console.log(`Спринт: ${progress}`)
  if (data.overview.gaps.length > 0) console.log(`Чего не хватает: ${data.overview.gaps.length}`)
  return 0
}

// Запуск только как программы: при импорте в тестах ничего не пишется.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  process.exitCode = await main()
}
