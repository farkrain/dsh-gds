/**
 * Тесты документации: frontmatter, сборка, проверка расхождений, markdown→HTML.
 *
 * Проверки идут на временных каталогах; проект не затрагивается.
 *
 * Запуск: node tests/docs.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  KINDS,
  STATUSES,
  buildGdd,
  checkDocs,
  listFragments,
  markdownToHtml,
  parseFrontmatter,
  readIndex,
  renderDocument,
  stripServiceSections,
} from '../plugin/docs.mjs'
import { findBrowser, printArguments } from '../plugin/pdf.mjs'
import { runWithChildProcess } from '../plugin/commands.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let failures = 0
let passed = 0
let skipped = 0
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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-docs-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

/** Создаёт каталог документации с заданными фрагментами. */
function makeDocs(name, index, fragments) {
  const root = join(tmp, name)
  mkdirSync(join(root, 'design', 'gdd'), { recursive: true })
  const docs = join(root, 'design', 'gdd')
  writeFileSync(join(docs, 'INDEX.md'), index, 'utf8')
  for (const [file, text] of Object.entries(fragments)) {
    const full = join(docs, file)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text, 'utf8')
  }
  return docs
}

const FM = (id, extra = '') => `---\nid: ${id}\ntitle: ${id}\nstatus: actual\nkind: system\n${extra}---\n\n`

// ── frontmatter ──────────────────────────────────────────────────────────────

await check('frontmatter: скаляры разбираются', () => {
  const { fields, body } = parseFrontmatter('---\nid: SYS-A\ntitle: Бой\nstatus: draft\n---\n\nТело\n')
  assert.equal(fields.id, 'SYS-A')
  assert.equal(fields.title, 'Бой')
  assert.equal(fields.status, 'draft')
  assert.equal(body.trim(), 'Тело')
})

await check('frontmatter: список в скобках', () => {
  const { fields } = parseFrontmatter('---\nid: A\ndepends_on: [SYS-CORE, SYS-B]\n---\n')
  assert.deepEqual(fields.depends_on, ['SYS-CORE', 'SYS-B'])
})

await check('frontmatter: блочный список через дефис', () => {
  const { fields } = parseFrontmatter('---\nid: A\ndepends_on:\n  - SYS-CORE\n  - SYS-B\n---\n')
  assert.deepEqual(fields.depends_on, ['SYS-CORE', 'SYS-B'])
})

await check('frontmatter: кавычки снимаются', () => {
  const { fields } = parseFrontmatter('---\nid: A\ntitle: "Бой и мир"\n---\n')
  assert.equal(fields.title, 'Бой и мир')
})

await check('frontmatter: файл без frontmatter распознаётся', () => {
  const { fields, hasFrontmatter, body } = parseFrontmatter('# Просто текст\n')
  assert.equal(hasFrontmatter, false)
  assert.deepEqual(fields, {})
  assert.ok(body.includes('# Просто текст'))
})

await check('допустимые значения status и kind из ТЗ §14.3', () => {
  assert.deepEqual(STATUSES, ['draft', 'actual', 'frozen'])
  assert.deepEqual(KINDS, ['concept', 'lore', 'system', 'balance'])
})

// ── вырезание служебных разделов ─────────────────────────────────────────────

await check('вырезается «История изменений» до следующего заголовка', () => {
  const text = '# Система\n\nТекст.\n\n## История изменений\n\n- правка\n\n## Другое\n\nЕщё.\n'
  const out = stripServiceSections(text)
  assert.ok(!out.includes('История изменений'))
  assert.ok(!out.includes('правка'))
  assert.ok(out.includes('## Другое'))
})

await check('вырезается changelog и служебные пометки', () => {
  const text = '# А\n\nТекст.\n\n## Changelog\n\n- 2026\n\n## Служебное\n\nвнутреннее\n'
  const out = stripServiceSections(text)
  assert.ok(!out.includes('Changelog'))
  assert.ok(!out.includes('внутреннее'))
  assert.ok(out.includes('Текст.'))
})

// ── индекс ───────────────────────────────────────────────────────────────────

await check('readIndex: порядок строк сохраняется', () => {
  const docs = makeDocs(
    'index-order',
    '| ID | Название | Файл |\n|---|---|---|\n| A | Первый | `systems/a.md` |\n| B | Второй | `systems/b.md` |\n',
    { 'systems/a.md': '# А\n', 'systems/b.md': '# Б\n' },
  )
  const index = readIndex(docs)
  assert.equal(index.ok, true)
  assert.deepEqual(index.entries.map((e) => e.file), ['systems/a.md', 'systems/b.md'])
})

await check('readIndex: INDEX.md и GDD.md не считаются фрагментами', () => {
  const docs = makeDocs('index-self', '| Файл |\n|---|\n| `INDEX.md` |\n| `GDD.md` |\n', {})
  const index = readIndex(docs)
  assert.equal(index.ok, true)
  assert.equal(index.entries.length, 0)
})

await check('readIndex: нет индекса — понятная причина', () => {
  const index = readIndex(join(tmp, 'нет-такого'))
  assert.equal(index.ok, false)
  assert.ok(index.reason.includes('нет индекса'))
})

// ── сборка ───────────────────────────────────────────────────────────────────

await check('buildGdd: frontmatter вырезается, тело остаётся', () => {
  const docs = makeDocs(
    'build-basic',
    '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n',
    { 'systems/a.md': `${FM('SYS-A')}# Бой\n\nУрон 42.\n` },
  )
  const built = buildGdd(docs)
  assert.equal(built.ok, true)
  assert.equal(built.count, 1)
  assert.ok(built.text.includes('# Бой'))
  assert.ok(!built.text.includes('id: SYS-A'))
  assert.ok(!built.text.includes('status: actual'))
})

await check('buildGdd: порядок соответствует индексу, а не алфавиту', () => {
  const docs = makeDocs(
    'build-order',
    '| Файл |\n|---|\n| `systems/z.md` |\n| `systems/a.md` |\n',
    { 'systems/z.md': `${FM('Z')}# Последний по алфавиту\n`, 'systems/a.md': `${FM('A')}# Первый по алфавиту\n` },
  )
  const built = buildGdd(docs)
  assert.ok(built.text.indexOf('# Последний') < built.text.indexOf('# Первый'))
})

await check('buildGdd: отсутствующие файлы попадают в missing', () => {
  const docs = makeDocs('build-missing', '| Файл |\n|---|\n| `systems/none.md` |\n', {})
  const built = buildGdd(docs)
  assert.equal(built.ok, false)
  assert.deepEqual(built.missing, ['systems/none.md'])
})

await check('buildGdd: служебные разделы в сборку не идут', () => {
  const docs = makeDocs('build-service', '| Файл |\n|---|\n| `systems/a.md` |\n', {
    'systems/a.md': `${FM('A')}# А\n\nТекст.\n\n## История изменений\n\n- правка\n`,
  })
  const built = buildGdd(docs)
  assert.ok(built.ok)
  assert.ok(!built.text.includes('История изменений'))
})

await check('listFragments: находит вложенные и исключает индекс', () => {
  const docs = makeDocs('list', '| Файл |\n|---|\n', {
    'systems/a.md': '# A\n',
    'lore/deep/b.md': '# B\n',
  })
  const files = listFragments(docs)
  assert.ok(files.includes('systems/a.md'))
  assert.ok(files.includes('lore/deep/b.md'))
  assert.ok(!files.includes('INDEX.md'))
})

// ── проверка расхождений ─────────────────────────────────────────────────────

await check('checkDocs: чистый проект без находок', () => {
  const docs = makeDocs('check-clean', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n', {
    'systems/a.md': `${FM('SYS-A')}# А\n`,
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.stats.errors, 0)
})

await check('checkDocs: дубль ID ловится', () => {
  const docs = makeDocs(
    'check-dup-id',
    '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n| SYS-A | `systems/b.md` |\n',
    { 'systems/a.md': `${FM('SYS-A')}# А\n`, 'systems/b.md': `${FM('SYS-A')}# Б\n` },
  )
  const result = checkDocs(docs)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'duplicate-id'))
})

await check('checkDocs: фрагмент на диске вне индекса — предупреждение', () => {
  const docs = makeDocs('check-orphan', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n', {
    'systems/a.md': `${FM('SYS-A')}# А\n`,
    'systems/orphan.md': `${FM('SYS-ORPHAN')}# Сирота\n`,
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, true)
  assert.ok(result.findings.some((f) => f.code === 'orphan-fragment' && f.level === 'warning'))
})

await check('checkDocs: индекс ссылается на отсутствующий файл — ошибка', () => {
  const docs = makeDocs('check-missing', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/none.md` |\n', {})
  const result = checkDocs(docs)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'missing-fragment'))
})

await check('checkDocs: битая ссылка внутри фрагмента — ошибка', () => {
  const docs = makeDocs('check-link', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n', {
    'systems/a.md': `${FM('SYS-A')}# А\n\nСмотри [другой файл](./нет-такого.md).\n`,
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'broken-link'))
})

await check('checkDocs: рабочая ссылка не считается битой', () => {
  const docs = makeDocs('check-link-ok', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n| SYS-B | `systems/b.md` |\n', {
    'systems/a.md': `${FM('SYS-A')}# А\n\nСмотри [Б](./b.md).\n`,
    'systems/b.md': `${FM('SYS-B')}# Б\n`,
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
})

await check('checkDocs: неизвестный depends_on — ошибка', () => {
  const docs = makeDocs('check-dep', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n', {
    'systems/a.md': `${FM('SYS-A', 'depends_on: [SYS-NO]\n')}# А\n`,
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'unknown-dependency'))
})

await check('checkDocs: цикл в depends_on ловится', () => {
  const docs = makeDocs(
    'check-cycle',
    '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n| SYS-B | `systems/b.md` |\n',
    {
      'systems/a.md': `${FM('SYS-A', 'depends_on: [SYS-B]\n')}# А\n`,
      'systems/b.md': `${FM('SYS-B', 'depends_on: [SYS-A]\n')}# Б\n`,
    },
  )
  const result = checkDocs(docs)
  assert.equal(result.ok, false)
  assert.ok(result.findings.some((f) => f.code === 'dependency-cycle'))
})

await check('checkDocs: неверный status и kind — предупреждения', () => {
  const docs = makeDocs('check-status', '| ID | Файл |\n|---|---|\n| SYS-A | `systems/a.md` |\n', {
    'systems/a.md': '---\nid: SYS-A\ntitle: А\nstatus: готово\nkind: магия\n---\n\n# А\n',
  })
  const result = checkDocs(docs)
  assert.equal(result.ok, true)
  assert.ok(result.findings.some((f) => f.code === 'bad-status'))
  assert.ok(result.findings.some((f) => f.code === 'bad-kind'))
})

await check('checkDocs: файл без frontmatter — предупреждение', () => {
  const docs = makeDocs('check-nofm', '| ID | Файл |\n|---|---|\n| A | `systems/a.md` |\n', {
    'systems/a.md': '# Без frontmatter\n',
  })
  const result = checkDocs(docs)
  assert.ok(result.findings.some((f) => f.code === 'no-frontmatter'))
})

await check('checkDocs: нет индекса — ошибка no-index', () => {
  const result = checkDocs(join(tmp, 'нет-индекса'))
  assert.equal(result.ok, false)
  assert.equal(result.findings[0].code, 'no-index')
})

// ── markdown → HTML ──────────────────────────────────────────────────────────

await check('markdown: заголовки и абзацы', () => {
  const html = markdownToHtml('# Заголовок\n\nАбзац текста.\n')
  assert.ok(html.includes('<h1>Заголовок</h1>'))
  assert.ok(html.includes('<p>Абзац текста.</p>'))
})

await check('markdown: таблица превращается в table', () => {
  const html = markdownToHtml('| Параметр | Значение |\n|---|---|\n| Урон | 42 |\n')
  assert.ok(html.includes('<table>'))
  assert.ok(html.includes('<th>Параметр</th>'))
  assert.ok(html.includes('<td>Урон</td>'))
})

await check('markdown: списки нумерованные и маркированные', () => {
  const html = markdownToHtml('- один\n- два\n\n1. первый\n2. второй\n')
  assert.ok(html.includes('<ul>'))
  assert.ok(html.includes('<ol>'))
  assert.ok(html.includes('<li>один</li>'))
})

await check('markdown: код в блоке не интерпретируется', () => {
  const html = markdownToHtml('```\nconst a = 1 < 2\n```\n')
  assert.ok(html.includes('<pre><code>'))
  assert.ok(html.includes('1 &lt; 2'))
})

await check('markdown: HTML в тексте экранируется', () => {
  const html = markdownToHtml('Опасно: <script>alert(1)</script>\n')
  assert.ok(!html.includes('<script>'))
  assert.ok(html.includes('&lt;script&gt;'))
})

await check('markdown: жирный, курсив, инлайн-код, ссылка', () => {
  const html = markdownToHtml('**жирный** и *курсив*, `код`, [ссылка](https://example.com)\n')
  assert.ok(html.includes('<strong>жирный</strong>'))
  assert.ok(html.includes('<em>курсив</em>'))
  assert.ok(html.includes('<code>код</code>'))
  assert.ok(html.includes('<a href="https://example.com">ссылка</a>'))
})

await check('markdown: цитата и горизонтальная линия', () => {
  const html = markdownToHtml('> цитата\n\n---\n')
  assert.ok(html.includes('<blockquote>цитата</blockquote>'))
  assert.ok(html.includes('<hr>'))
})

await check('renderDocument: готовая страница с кодировкой и стилями', () => {
  const html = renderDocument('GDD', '# Тест\n')
  assert.ok(html.includes('<!doctype html>'))
  assert.ok(html.includes('charset="utf-8"'))
  assert.ok(html.includes('<h1>Тест</h1>'))
  assert.ok(html.includes('@page'))
})

// ── PDF ──────────────────────────────────────────────────────────────────────

// Браузер для PDF ищется по путям установки Edge и Chrome: на чистом Linux
// и macOS в CI их нет. Пропуск печатается явно — молчаливое уменьшение
// числа проверок выглядит как зелёный прогон.
if (process.platform === 'win32' || findBrowser() !== null) {
  await check('findBrowser: браузер для PDF найден', () => {
    const browser = findBrowser()
    assert.ok(browser !== null, 'ни Edge, ни Chrome не найдены')
    assert.ok(/msedge\.exe|chrome\.exe$/i.test(browser), browser)
  })
} else {
  skipped += 1
  console.log('skip findBrowser: браузер для PDF найден (нет Edge или Chrome)')
}

await check('printArguments: печать в файл без колонтитулов', () => {
  const args = printArguments('C:\\tmp\\doc.html', 'C:\\tmp\\doc.pdf')
  assert.ok(args.includes('--headless'))
  assert.ok(args.includes('--no-pdf-header-footer'))
  assert.ok(args.includes('--print-to-pdf=C:\\tmp\\doc.pdf'))
  assert.ok(args.some((arg) => arg.startsWith('file:///C:/tmp/doc.html')))
})

await check('runWithChildProcess работает без сервиса subprocess', () => {
  const result = runWithChildProcess([process.execPath, '-e', 'console.log("ok")'], process.cwd(), 30000)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.exitCode, 0)
  assert.ok(result.stdout.includes('ok'))
})

await check('runWithChildProcess сообщает о ненайденной программе', () => {
  const result = runWithChildProcess(['нет-такой-программы-12345'], process.cwd(), 10000)
  assert.equal(result.ok, false)
  assert.ok(result.reason.includes('не найдена'), result.reason)
})

await check('runWithChildProcess возвращает код неуспеха', () => {
  const result = runWithChildProcess([process.execPath, '-e', 'process.exit(3)'], process.cwd(), 30000)
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, 3)
})

// ── шаблон проекта ───────────────────────────────────────────────────────────

await check('шаблон INDEX.md разбирается без находок', () => {
  const dir = join(tmp, 'template')
  mkdirSync(join(dir, 'design', 'gdd'), { recursive: true })
  writeFileSync(
    join(dir, 'design', 'gdd', 'INDEX.md'),
    readFileSync(join(ROOT, 'templates', 'design', 'gdd', 'INDEX.md'), 'utf8'),
    'utf8',
  )
  const result = checkDocs(join(dir, 'design', 'gdd'))
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.stats.indexed, 0)
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло, ${skipped} пропущено`)
  process.exitCode = 1
} else if (skipped > 0) {
  console.log(`\nвсе проверки прошли: ${passed} (пропущено ${skipped} — платформа)`)
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
