/**
 * Тесты переезда проекта: служебные каталоги другого инструмента в архив.
 *
 * Зачем: это операция, которая **перемещает** файлы. Ошибка здесь не
 * показывается сообщением — она теряет историю проекта. Поэтому проверяется
 * не «работает ли», а «ничего ли не потерялось»: каждый перенесённый файл
 * должен найтись в архиве, а повторный прогон — ничего не делать.
 *
 * Запуск: node tests/migrate.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  OTHER_TOOL_SERVICE,
  archiveName,
  importProject,
  migrateProject,
  planMigrate,
  planSkeleton,
} from '../plugin/commands.mjs'
import { MAX_FILES, SKIP_DIRS } from '../plugin/scan.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATES = join(ROOT, 'templates')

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

/** Временный каталог, который удаляется после проверки. */
function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `era-${label}-`))
}

/** Каталог со служебными каталогами другого инструмента. */
function legacyProject() {
  const dir = tempDir('legacy')
  mkdirSync(join(dir, '.dsh', 'skills', 'adopt'), { recursive: true })
  writeFileSync(join(dir, '.dsh', 'core.md'), '# китайские правила\n', 'utf8')
  writeFileSync(join(dir, '.dsh', 'skills', 'adopt', 'SKILL.md'), '---\nname: adopt\n---\n', 'utf8')
  mkdirSync(join(dir, '.claude', 'docs'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'docs', 'x.md'), '# документ\n', 'utf8')
  writeFileSync(join(dir, 'CLAUDE.md'), '# DeepSeek Game Studios\n', 'utf8')
  writeFileSync(join(dir, 'AGENTS.md'), '# AGENTS.md — инструкция\n' + 'текст\n'.repeat(200), 'utf8')
  writeFileSync(join(dir, '.dsgs-installed.json'), '{"written":[]}\n', 'utf8')
  mkdirSync(join(dir, 'dsh-src', 'skills'), { recursive: true })
  writeFileSync(join(dir, 'dsh-src', 'skills', 'a.md'), 'x\n', 'utf8')
  mkdirSync(join(dir, 'DSGS Skill Testing Framework'), { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# проект\n', 'utf8')
  writeFileSync(join(dir, 'project.yaml'), 'engine: godot\n', 'utf8')
  return dir
}

// ── список служебного ────────────────────────────────────────────────────────

check('служебное перечислено явно', () => {
  for (const name of ['.dsh', '.claude', 'CLAUDE.md', 'dsh-src', '.dsgs-installed.json']) {
    assert.ok(OTHER_TOOL_SERVICE.includes(name), `${name} должен быть в списке`)
  }
})

check('список служебного не трогает содержимое проекта', () => {
  for (const keep of ['docs', 'design', 'production', 'src', 'server', 'tools', 'STATE.md', 'AGENTS.md']) {
    assert.ok(!OTHER_TOOL_SERVICE.includes(keep), `${keep} — не служебное`)
  }
})

// ── план ─────────────────────────────────────────────────────────────────────

check('planMigrate: находит служебное и не пишет', () => {
  const dir = legacyProject()
  try {
    const plan = planMigrate(dir)
    assert.deepEqual(plan.present.sort(), ['.claude', '.dsh', '.dsgs-installed.json', 'CLAUDE.md', 'dsh-src', 'DSGS Skill Testing Framework'].sort())
    assert.equal(plan.rewriteAgents, true, 'прежняя инструкция должна стать картой')
    // Ничего не перенесено: план — это чтение.
    assert.ok(existsSync(join(dir, '.dsh', 'core.md')))
    assert.ok(existsSync(join(dir, 'CLAUDE.md')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('planMigrate: карту проекта не переписывает', () => {
  const dir = tempDir('map')
  try {
    writeFileSync(join(dir, 'AGENTS.md'), '# Карта проекта\n\nэто карта\n', 'utf8')
    const plan = planMigrate(dir)
    assert.equal(plan.rewriteAgents, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('planMigrate: чистая папка ничего не требует', () => {
  const dir = tempDir('clean')
  try {
    const plan = planMigrate(dir)
    assert.deepEqual(plan.present, [])
    assert.equal(plan.rewriteAgents, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('archiveName: уникален при повторном вызове', () => {
  const dir = tempDir('archive')
  try {
    const first = archiveName(dir)
    mkdirSync(first, { recursive: true })
    const second = archiveName(dir)
    assert.notEqual(first, second, 'имя архива не должно совпадать')
    assert.ok(second.includes('.archive'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── перенос ──────────────────────────────────────────────────────────────────

check('migrateProject: переносит служебное в архив', () => {
  const dir = legacyProject()
  try {
    const done = migrateProject(dir, TEMPLATES)
    assert.equal(done.empty, false)
    for (const name of OTHER_TOOL_SERVICE) {
      assert.ok(!existsSync(join(dir, name)), `${name} должен уйти из корня`)
      assert.ok(existsSync(join(done.archive, name)), `${name} должен быть в архиве`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('migrateProject: содержимое архива сохранено целиком', () => {
  // Перенос — не удаление: каждый файл должен читаться на новом месте.
  const dir = legacyProject()
  try {
    const done = migrateProject(dir, TEMPLATES)
    assert.equal(readFileSync(join(done.archive, '.dsh', 'core.md'), 'utf8'), '# китайские правила\n')
    assert.equal(readFileSync(join(done.archive, '.claude', 'docs', 'x.md'), 'utf8'), '# документ\n')
    assert.ok(existsSync(join(done.archive, '.dsh', 'skills', 'adopt', 'SKILL.md')))
    assert.equal(readdirSync(join(done.archive, '.dsh', 'skills')).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('migrateProject: прежняя инструкция в архиве, карта на её месте', () => {
  const dir = legacyProject()
  try {
    const done = migrateProject(dir, TEMPLATES)
    const archived = readFileSync(join(done.archive, 'AGENTS.md'), 'utf8')
    assert.ok(archived.startsWith('# AGENTS.md — инструкция'), 'прежний текст сохранён')

    const map = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    assert.ok(map.startsWith('# Карта проекта'))
    assert.ok(map.includes('rules/core.md'), 'карта ссылается на правила, а не пересказывает их')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('migrateProject: карта влезает в бюджет промта', () => {
  // 65 536 — общий бюджет инструкций; карта должна оставлять место правилам.
  const map = readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8')
  const bytes = Buffer.byteLength(map, 'utf8')
  assert.ok(bytes < 4096, `карта ${bytes} Б — больше 4 КБ`)
  assert.ok(bytes > 1000, `карта ${bytes} Б — подозрительно мало`)
})

check('migrateProject: карта без BOM и без CRLF', () => {
  const map = readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8')
  assert.notEqual(map.charCodeAt(0), 0xfeff)
  assert.ok(!map.includes('\r\n'))
  assert.ok(map.endsWith('\n'))
})

check('migrateProject: файлы проекта не тронуты', () => {
  const dir = legacyProject()
  try {
    migrateProject(dir, TEMPLATES)
    assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), '# проект\n')
    assert.equal(readFileSync(join(dir, 'project.yaml'), 'utf8'), 'engine: godot\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('migrateProject: повторный прогон ничего не делает', () => {
  const dir = legacyProject()
  try {
    const first = migrateProject(dir, TEMPLATES)
    const mapBefore = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    const second = migrateProject(dir, TEMPLATES)
    assert.equal(second.empty, true, 'второй прогон должен быть пустым')
    assert.deepEqual(second.moved, [])
    assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), mapBefore, 'карта не перезаписана')
    assert.ok(existsSync(first.archive), 'архив первого прогона на месте')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('migrateProject: два прогона не затирают историю архива', () => {
  // Второй архив должен получить другой каталог, а не лечь поверх первого.
  const dir = legacyProject()
  try {
    const first = migrateProject(dir, TEMPLATES)
    mkdirSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, '.claude', 'settings.json'), '{}\n', 'utf8')
    const second = migrateProject(dir, TEMPLATES)
    assert.notEqual(second.archive, first.archive, 'архивы не должны совпадать')
    assert.ok(existsSync(join(first.archive, '.dsh', 'core.md')), 'первый архив цел')
    assert.ok(existsSync(join(second.archive, '.claude', 'settings.json')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── импорт ───────────────────────────────────────────────────────────────────

// ── скрипты прежнего каркаса в импорте ───────────────────────────────────────
//
// Плагин самодостаточен: свои инструменты он берёт из своего каталога. Скрипты
// из `tools/` источника — чужие, и на них не опирается ни одна команда. Их не
// выбрасываем (у проекта могут быть свои), но называем в отчёте, чтобы они не
// приезжали молча и не выглядели частью новой структуры.

check('importProject: скрипты из tools/ попадают в отчёт', () => {
  const from = tempDir('src-scripts')
  const to = tempDir('dst-scripts')
  try {
    mkdirSync(join(from, 'tools'), { recursive: true })
    writeFileSync(join(from, 'tools', 'check-state.mjs'), '// чужой\n', 'utf8')
    writeFileSync(join(from, 'tools', 'helper.ps1'), '# свой\n', 'utf8')
    writeFileSync(join(from, 'tools', 'notes.md'), '# не скрипт\n', 'utf8')
    writeFileSync(join(from, 'README.md'), '# проект\n', 'utf8')

    const result = importProject(from, to)
    assert.deepEqual(result.scripts.sort(), ['tools/check-state.mjs', 'tools/helper.ps1'])
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: без tools/ список скриптов пуст', () => {
  const from = tempDir('src-noscripts')
  const to = tempDir('dst-noscripts')
  try {
    writeFileSync(join(from, 'README.md'), '# проект\n', 'utf8')
    const result = importProject(from, to)
    assert.deepEqual(result.scripts, [])
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: служебное другого инструмента не приезжает', () => {
  const from = legacyProject()
  const to = tempDir('import')
  try {
    const result = importProject(from, to)
    for (const name of OTHER_TOOL_SERVICE) {
      assert.ok(!existsSync(join(to, name)), `${name} не должен копироваться`)
    }
    assert.ok(existsSync(join(to, 'README.md')), 'содержимое проекта копируется')
    assert.ok(result.copied.includes('README.md'))
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: сборочные каталоги не копируются', () => {
  // Раньше сканер и импорт расходились: сканер не считал dist, а импорт
  // тащил его целиком — на реальном проекте это 22 ГБ.
  const from = tempDir('build-src')
  const to = tempDir('build-dst')
  try {
    for (const dir of ['dist', 'node_modules', 'build', 'var']) {
      mkdirSync(join(from, dir), { recursive: true })
      writeFileSync(join(from, dir, 'f.txt'), 'x\n', 'utf8')
    }
    mkdirSync(join(from, 'src'), { recursive: true })
    writeFileSync(join(from, 'src', 'main.gd'), 'extends Node\n', 'utf8')

    importProject(from, to)
    for (const dir of ['dist', 'node_modules', 'build', 'var']) {
      assert.ok(!existsSync(join(to, dir)), `${dir} не должен копироваться`)
    }
    assert.ok(existsSync(join(to, 'src', 'main.gd')))
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: список пропуска — тот же, что у сканера', () => {
  // Один список на два ответа. Если разойдутся, сканер скажет одно число,
  // а импорт скопирует другое.
  const from = tempDir('skip-src')
  const to = tempDir('skip-dst')
  try {
    for (const dir of SKIP_DIRS) {
      mkdirSync(join(from, dir), { recursive: true })
      writeFileSync(join(from, dir, 'f.txt'), 'x\n', 'utf8')
    }
    mkdirSync(join(from, 'src'), { recursive: true })
    writeFileSync(join(from, 'src', 'a.gd'), 'x\n', 'utf8')
    importProject(from, to)
    for (const dir of SKIP_DIRS) {
      assert.ok(!existsSync(join(to, dir)), `${dir} из SKIP_DIRS не должен копироваться`)
    }
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: предел файлов — тот же, что у сканера', () => {
  // Два предела (30 000 и 20 000) теряли файлы: сканер видел 22 178,
  // импорт копировал 20 000 и молчал о потере.
  assert.equal(MAX_FILES, 30000)
  const from = tempDir('limit-src')
  const to = tempDir('limit-dst')
  try {
    mkdirSync(join(from, 'src'), { recursive: true })
    for (let i = 0; i < 12; i += 1) {
      writeFileSync(join(from, 'src', `f${i}.txt`), 'x\n', 'utf8')
    }
    const result = importProject(from, to, { limit: 5 })
    assert.equal(result.truncated, true, 'усечение должно быть видно в результате')
    assert.ok(result.copied.length <= 5)
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

check('importProject: существующие файлы не перезаписываются', () => {
  const from = tempDir('merge-src')
  const to = tempDir('merge-dst')
  try {
    mkdirSync(join(from, 'docs'), { recursive: true })
    writeFileSync(join(from, 'docs', 'SPEC.md'), 'новый\n', 'utf8')
    writeFileSync(join(from, 'docs', 'OTHER.md'), 'принесённый\n', 'utf8')
    mkdirSync(join(to, 'docs'), { recursive: true })
    writeFileSync(join(to, 'docs', 'SPEC.md'), 'свой\n', 'utf8')

    const result = importProject(from, to)
    assert.equal(readFileSync(join(to, 'docs', 'SPEC.md'), 'utf8'), 'свой\n', 'своё не перезаписано')
    assert.equal(readFileSync(join(to, 'docs', 'OTHER.md'), 'utf8'), 'принесённый\n')
    assert.deepEqual(result.kept, ['docs/SPEC.md'])
  } finally {
    rmSync(from, { recursive: true, force: true })
    rmSync(to, { recursive: true, force: true })
  }
})

// ── скелет ───────────────────────────────────────────────────────────────────

check('скелет создаёт карту проекта', () => {
  const dir = tempDir('skeleton')
  try {
    const plan = planSkeleton(dir)
    assert.ok(plan.create.includes('AGENTS.md'), 'AGENTS.md должен быть в скелете')
    assert.ok(plan.create.includes('STATE.md'))
    assert.ok(plan.create.includes('docs/PLAN.md'))
    assert.ok(plan.create.includes('production/sprint.yaml'))
    // Плана — чтение, а не запись.
    assert.ok(!existsSync(join(dir, 'AGENTS.md')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('скелет не содержит служебного другого инструмента', () => {
  const dir = tempDir('skeleton-clean')
  try {
    const plan = planSkeleton(dir)
    for (const name of plan.create) {
      assert.ok(!name.startsWith('.dsh'), 'скелет не создаёт .dsh')
      assert.ok(!name.startsWith('.claude'), 'скелет не создаёт .claude')
      assert.ok(name !== 'CLAUDE.md', 'скелет не создаёт CLAUDE.md')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
