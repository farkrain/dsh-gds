/**
 * Тесты скиллов `dashboard` и `ui-check`: офлайн-снимок и разбор скриншота.
 *
 * Оба инструмента работают с тем, чего нельзя проверить глазами в тесте:
 * один пишет HTML, другой ходит в сеть. Поэтому проверяется то, что
 * действительно может сломаться молча: экранирование текста проекта в HTML
 * (одна `<` ломает страницу), и обработка недоступной модели (без неё скилл
 * «работает», но не читает ни одной подписи).
 *
 * Запуск: node tests/dashboard.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { collectDashboard, escapeHtml, renderDashboard } from '../tools/era-dashboard.mjs'
import { DEFAULT_PROMPT, MAX_IMAGE_BYTES, defaultModel, describeImage } from '../tools/era-vision.mjs'

let failures = 0
let passed = 0
async function check(label, run) {
  try {
    await run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const dirs = []
function tempDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `era-dash-${label}-`))
  dirs.push(dir)
  return dir
}

function cleanup() {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}

/** Проект со спринтом, планом и состоянием. */
function makeProject(label) {
  const dir = tempDir(label)
  mkdirSync(join(dir, 'production'), { recursive: true })
  mkdirSync(join(dir, 'docs'), { recursive: true })
  mkdirSync(join(dir, 'design/gdd'), { recursive: true })
  writeFileSync(
    join(dir, 'production/sprint.yaml'),
    [
      'epics:',
      '  - id: E-1',
      '    title: Эпик',
      '    plan: PL-01',
      '    stories:',
      '      - id: S-1',
      '        title: Сторис',
      '        tasks:',
      '          - id: T-1',
      '            title: Сделано',
      '            status: done',
      '          - id: T-2',
      '            title: Следующее',
      '            status: todo',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(dir, 'docs/PLAN.md'),
    ['# План', '', '## PL-01 — Крупная задача', '', '**Статус:** active', ''].join('\n'),
    'utf8',
  )
  writeFileSync(join(dir, 'design/gdd/INDEX.md'), '# Индекс\n', 'utf8')
  writeFileSync(join(dir, 'docs/DECISIONS-PENDING.md'), '# Вопросы\n', 'utf8')
  writeFileSync(join(dir, 'STATE.md'), '# Где мы\n\n## Этап\n\nпродакшен\n', 'utf8')
  return dir
}

/** Снимок, как его отдаёт страница настроек. */
function sampleSnapshot(overrides = {}) {
  return {
    overview: {
      stage: 'продакшен',
      sprint: {
        tasks: 2,
        done: 1,
        doing: 0,
        todo: 1,
        blocked: 0,
        dropped: 0,
        percent: 50,
        next: { id: 'T-2', title: 'Следующее' },
        ready: [{ id: 'T-2', title: 'Следующее' }],
        readyTotal: 1,
      },
      pending: [],
      blockers: [],
      drift: { ok: true, errors: 0, warnings: 0, findings: [] },
      gaps: [],
      problems: [],
      cwdKnown: true,
      ...overrides,
    },
  }
}

// ── экранирование ───────────────────────────────────────────────────────────

check('escapeHtml: угловые скобки не ломают разметку', () => {
  // Название задачи вида `<T-1> сделать` закрыло бы тег и сломало страницу.
  assert.equal(escapeHtml('<T-1>'), '&lt;T-1&gt;')
  assert.equal(escapeHtml('a & b'), 'a &amp; b')
  assert.equal(escapeHtml('"кавычки"'), '&quot;кавычки&quot;')
})

check('escapeHtml: null и undefined не печатаются как текст', () => {
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
})

// ── разметка ────────────────────────────────────────────────────────────────

check('renderDashboard: полный документ с закрывающим тегом', () => {
  const html = renderDashboard(sampleSnapshot())
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.ok(html.trimEnd().endsWith('</html>'))
  assert.ok(html.includes('<meta charset="utf-8">'), 'кодировка обязательна: страница на русском')
  assert.ok(html.includes('lang="ru"'))
})

check('renderDashboard: показывает прогресс спринта', () => {
  const html = renderDashboard(sampleSnapshot())
  assert.ok(html.includes('1 из 2'), 'прогресс не показан')
  assert.ok(html.includes('50%'))
  assert.ok(html.includes('Следующее'), 'следующая задача не показана')
})

check('renderDashboard: экранирует название задачи', () => {
  const data = sampleSnapshot()
  data.overview.sprint.next = { id: 'T-2', title: '<script>alert(1)</script>' }
  const html = renderDashboard(data)
  assert.ok(!html.includes('<script>alert(1)</script>'), 'текст проекта попал в разметку как код')
  assert.ok(html.includes('&lt;script&gt;'), 'текст должен быть экранирован')
})

check('renderDashboard: без спринта не падает', () => {
  const html = renderDashboard({ overview: { sprint: null, gaps: [], problems: [] } })
  assert.ok(html.includes('Данных нет.'), 'пустой проект должен говорить об этом')
})

check('renderDashboard: пустые разделы не занимают места', () => {
  // Карточка «блокеров нет» на каждом открытии — это шум, а не информация.
  const html = renderDashboard(sampleSnapshot())
  assert.ok(!html.includes('Заблокировано'))
  assert.ok(!html.includes('Ждёт решения'))
  assert.ok(!html.includes('Чего не хватает'))
})

check('renderDashboard: блокеры и пробелы показываются, когда есть', () => {
  const html = renderDashboard(
    sampleSnapshot({
      blockers: [{ id: 'B-1', title: 'ждём сервер' }],
      gaps: [{ file: 'docs/PLAN.md', title: 'план', why: 'без него нет шагов' }],
    }),
  )
  assert.ok(html.includes('Заблокировано'))
  assert.ok(html.includes('ждём сервер'))
  assert.ok(html.includes('Чего не хватает'))
  assert.ok(html.includes('docs/PLAN.md'))
})

check('renderDashboard: расхождения показываются с подробностями', () => {
  const html = renderDashboard(
    sampleSnapshot({
      drift: {
        ok: false,
        errors: 1,
        warnings: 2,
        findings: [{ where: 'STATE.md', message: 'задача не из плана' }],
      },
    }),
  )
  assert.ok(html.includes('Ошибок: 1'))
  assert.ok(html.includes('задача не из плана'))
})

check('renderDashboard: проблемы чтения называются', () => {
  const html = renderDashboard(
    sampleSnapshot({ problems: ['нет файла плана: production/sprint.yaml'] }),
  )
  assert.ok(html.includes('Проект не прочитан'))
  assert.ok(html.includes('production/sprint.yaml'))
})

// ── сбор из проекта ────────────────────────────────────────────────────────

await check('collectDashboard: читает реальный проект', async () => {
  const dir = makeProject('real')
  const data = await collectDashboard(dir)
  assert.equal(data.overview.cwdKnown, true)
  assert.equal(data.overview.sprint.tasks, 2)
  assert.equal(data.overview.sprint.done, 1)
  assert.equal(data.overview.stage, 'продакшен')
})

await check('collectDashboard: сервер не проверяется — это офлайн-снимок', async () => {
  // Снимок нужен и без запущенного локального сервера: проверка порта на
  // машине без сервера висела бы секундами и всё равно дала бы «нет».
  const dir = makeProject('offline')
  const data = await collectDashboard(dir)
  assert.equal(data.models.server.up, false)
  assert.ok(data.models.server.error.includes('офлайн'))
})

await check('снимок в HTML не содержит незакрытых тегов', async () => {
  const dir = makeProject('tags')
  const data = await collectDashboard(dir)
  const html = renderDashboard(data)
  for (const tag of ['html', 'head', 'body', 'title', 'style']) {
    const open = (html.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length
    const close = (html.match(new RegExp(`</${tag}>`, 'g')) ?? []).length
    assert.equal(open, close, `тег ${tag}: открыт ${open}, закрыт ${close}`)
  }
})

// ── vision ─────────────────────────────────────────────────────────────────

await check('describeImage: без файла называет причину', async () => {
  const result = await describeImage({ image: '' })
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('не указан файл'))
})

await check('describeImage: несуществующий файл — не сетевой запрос', async () => {
  const result = await describeImage({ image: join(tmpdir(), 'нет-такого-файла-12345.png') })
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('не найден'))
})

await check('describeImage: пустой файл отклоняется до запроса', async () => {
  const dir = tempDir('vision-empty')
  const file = join(dir, 'empty.png')
  writeFileSync(file, '', 'utf8')
  const result = await describeImage({ image: file })
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('пуст'))
})

await check('describeImage: слишком большой файл отклоняется', async () => {
  // Картинка больше предела модель всё равно не прочитает, а запрос
  // займёт минуты и вернёт таймаут.
  const dir = tempDir('vision-big')
  const file = join(dir, 'big.png')
  writeFileSync(file, Buffer.alloc(MAX_IMAGE_BYTES + 1))
  const result = await describeImage({ image: file })
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('больше предела'), result.reason)
})

await check('describeImage: недоступная модель называет причину, а не молчит', async () => {
  // Порт 9 закрыт: запрос должен быстро упасть с объяснением, а не висеть.
  const dir = tempDir('vision-offline')
  const file = join(dir, 'shot.png')
  // Настоящий маленький PNG: 1×1 пиксель.
  writeFileSync(
    file,
    Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001' +
        '0d0a2db40000000049454e44ae426082',
      'hex',
    ),
  )
  const result = await describeImage({
    image: file,
    url: 'http://127.0.0.1:9',
    timeout: 3000,
  })
  assert.equal(result.ok, false)
  assert.ok(result.reason.length > 10, 'причина должна быть названа')
})

await check('defaultModel: берёт модель из конфигурации', () => {
  assert.equal(defaultModel({ vision: { model: 'qwen2.5vl:7b' } }), 'qwen2.5vl:7b')
  assert.equal(defaultModel({ vision: {} }), 'qwen2.5vl:3b')
  assert.equal(defaultModel(), 'qwen2.5vl:3b')
})

await check('вопрос по умолчанию спрашивает про подписи', () => {
  // Смысл проверки — увидеть текст на экране: сырые ключи вместо подписей
  // и обрезанные блоки. Без этого вопроса модель пересказывает картинку.
  assert.ok(DEFAULT_PROMPT.includes('подписи'))
  assert.ok(DEFAULT_PROMPT.includes('обрезанные'))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
