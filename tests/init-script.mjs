/**
 * Тесты скрипта инициализации и точности guard'а DSGS.
 *
 * Скрипт запускается как отдельный процесс — ровно так его запускает модель
 * по инструкции скилла. Каталоги создаются во временной папке.
 *
 * Запуск: node tests/init-script.mjs
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../plugin/config.mjs'
import { planSkeleton } from '../plugin/commands.mjs'
import { buildGuards, invokesDsgsInit } from '../plugin/guards.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'tools', 'gds-init.mjs')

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-init-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

function tempDir(name) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Запуск скрипта так, как его запускает модель. */
function runInit(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { code: result.status, out: result.stdout ?? '', err: result.stderr ?? '' }
}

// ── скрипт ───────────────────────────────────────────────────────────────────

check('скрипт отказывается работать без --target', () => {
  const result = runInit([])
  assert.equal(result.code, 2)
  assert.ok(result.err.includes('Не указан каталог'))
})

check('скрипт отказывается работать с несуществующим каталогом', () => {
  const result = runInit(['--target', join(tmp, 'нет-такого')])
  assert.equal(result.code, 2)
  assert.ok(result.err.includes('не найден'))
})

check('--check показывает план и ничего не создаёт', () => {
  const dir = tempDir('check-only')
  const result = runInit(['--target', dir, '--check'])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Проверка без записи'))
  assert.ok(result.out.includes('Будет создано'))
  assert.equal(readdirSync(dir).length, 0, 'каталог должен остаться пустым')
})

check('полный прогон создаёт скелет и отчитывается', () => {
  const dir = tempDir('full')
  // Число берём у плана, а не хардкодом: скелет растёт (так добавилась карта
  // проекта), и тест не должен падать от того, что работа сделана.
  const expected = planSkeleton(dir).create.length
  const result = runInit(['--target', dir])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Пустая папка'))
  assert.ok(result.out.includes(`Создано: ${expected}`), result.out)
  assert.ok(existsSync(join(dir, 'docs/SPEC.md')))
  assert.ok(existsSync(join(dir, 'STATE.md')))
  assert.ok(existsSync(join(dir, 'AGENTS.md')), 'карта проекта должна появиться')
})

check('повторный прогон ничего не перезаписывает', () => {
  const dir = tempDir('twice')
  runInit(['--target', dir])
  writeFileSync(join(dir, 'docs/SPEC.md'), 'моя правка')
  const result = runInit(['--target', dir])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Уже было, не тронуто'))
  assert.equal(readFileSync(join(dir, 'docs/SPEC.md'), 'utf8'), 'моя правка')
})

check('--quiet печатает только итог, без списков', () => {
  const dir = tempDir('quiet')
  const expected = planSkeleton(dir).create.length
  const result = runInit(['--target', dir, '--quiet'])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes(`Создано: ${expected}`), result.out)
  assert.ok(!result.out.includes('+ docs/SPEC.md'), 'список файлов печататься не должен')
  assert.ok(existsSync(join(dir, 'docs/SPEC.md')))
})

check('в существующем проекте скрипт называет его тип', () => {
  const dir = tempDir('godot')
  writeFileSync(join(dir, 'project.godot'), '')
  const result = runInit(['--target', dir])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Godot'), result.out)
})

check('импорт копирует слиянием и не перезаписывает', () => {
  const source = tempDir('src')
  const target = tempDir('dst')
  mkdirSync(join(source, 'src'))
  writeFileSync(join(source, 'src/main.gd'), 'extends Node')
  writeFileSync(join(source, 'README.md'), 'чужой')
  writeFileSync(join(target, 'README.md'), 'мой')

  const result = runInit(['--target', target, '--from', source])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Скопировано файлов: 1'))
  assert.equal(readFileSync(join(target, 'README.md'), 'utf8'), 'мой')
  assert.equal(readFileSync(join(target, 'src/main.gd'), 'utf8'), 'extends Node')
})

check('импорт сначала печатает отчёт об источнике', () => {
  const source = tempDir('src-scan')
  const target = tempDir('dst-scan')
  writeFileSync(join(source, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(source, 'main.gd'), 'extends Node')
  const result = runInit(['--target', target, '--from', source])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Сканирование источника'), result.out)
  assert.ok(result.out.includes('Godot'), result.out)
  assert.ok(result.out.includes('GDScript'), result.out)
})

check('импорт предлагает недостающие документы, но не создаёт их', () => {
  const source = tempDir('src-propose')
  const target = tempDir('dst-propose')
  writeFileSync(join(source, 'main.gd'), 'extends Node')
  const result = runInit(['--target', target, '--from', source])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Чего не хватает'), result.out)
  assert.ok(result.out.includes('docs/SPEC.md'), result.out)
  assert.equal(existsSync(join(target, 'docs/SPEC.md')), false, 'молча создавать документы нельзя')
})

check('--scan показывает картину и ничего не пишет', () => {
  const dir = tempDir('scan-only')
  writeFileSync(join(dir, 'project.godot'), 'config_version=5\n')
  writeFileSync(join(dir, 'main.gd'), 'extends Node')
  const result = runInit(['--target', dir, '--scan'])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Файлов:'), result.out)
  assert.ok(result.out.includes('Движок: Godot'), result.out)
  assert.equal(existsSync(join(dir, 'STATE.md')), false)
  assert.equal(existsSync(join(dir, 'docs')), false)
})

check('--scan на пустой папке называет её пустой', () => {
  const result = runInit(['--target', tempDir('scan-empty'), '--scan'])
  assert.equal(result.code, 0)
  assert.ok(result.out.includes('Папка пустая'), result.out)
})

// ── guard DSGS ───────────────────────────────────────────────────────────────

check('guard ловит реальный запуск скрипта DSGS', () => {
  assert.equal(invokesDsgsInit('pwsh -NoProfile -File "C:\\x\\dsgs-init.ps1" -Target .'), true)
  assert.equal(invokesDsgsInit('powershell -File C:/x/dsgs-init.ps1'), true)
  assert.equal(invokesDsgsInit('& "C:\\x\\dsgs-init.ps1" -Confirm'), true)
})

check('guard не срабатывает на упоминание пути (чтение файла)', () => {
  assert.equal(invokesDsgsInit('Get-ChildItem "C:\\Users\\user\\.dsh\\skills\\dsgs-init" -Recurse'), false)
  assert.equal(invokesDsgsInit('Select-String -Path "C:\\x\\dsgs-init.ps1" -Pattern foo'), false)
  assert.equal(invokesDsgsInit('node tools/check.mjs --name dsgs-init'), false)
})

check('guard не срабатывает на текст коммита', () => {
  assert.equal(invokesDsgsInit('git commit -m "убрал dsgs-init из правил"'), false)
})

check('через сервис guard: чтение пути разрешено, запуск запрещён', () => {
  const guards = buildGuards(normalizeConfig({ guards: { enabled: true } }))
  const find = (command) => {
    for (const guard of guards) {
      const reason = guard({ name: 'pwsh', arguments: { command } })
      if (reason !== undefined && reason.includes('DSGS')) return reason
    }
    return undefined
  }
  assert.equal(find('Get-ChildItem "C:\\Users\\user\\.dsh\\skills\\dsgs-init"'), undefined)
  assert.ok(find('pwsh -NoProfile -File "C:\\x\\dsgs-init.ps1" -Target .'))
})

// ── карта проекта не врёт о файлах ───────────────────────────────────────────

check('карта проекта ссылается только на создаваемые файлы', () => {
  // AGENTS.md — карта: «что где лежит». Ссылка на файл, которого нет,
  // отправляет человека и агента искать пустоту. Так было с
  // `docs/JOURNAL.md`: журнал живёт в `.agents/journal/` по направлениям,
  // а карта указывала на несуществующий файл — и попадала в каждый новый
  // проект.
  const map = readFileSync(join(ROOT, 'templates', 'AGENTS.md'), 'utf8')
  const skeleton = new Set(planSkeleton(mkdtempSync(join(tmpdir(), 'gds-map-'))).create)
  const promised = [
    ...map.matchAll(/`((?:docs|design|production)\/[\w./-]+\.(?:md|yaml))`/g),
  ].map((match) => match[1])

  assert.ok(promised.length >= 4, `в карте не нашлось ссылок: ${promised.join(', ')}`)

  // Известные исключения: их создаёт не скелет, а другой шаг.
  const later = new Set([
    'docs/engine-reference/VERSION.md', // появляется после /setup-engine
  ])

  const broken = promised.filter((path) => !skeleton.has(path) && !later.has(path))
  assert.deepEqual(broken, [], `карта ссылается на несуществующее: ${broken.join(', ')}`)
})

check('карта не обещает журнал в docs/', () => {
  // Журнал — каталог `.agents/journal/`, по файлу на направление. Обещание
  // `docs/JOURNAL.md` — прямая ложь о структуре.
  const map = readFileSync(join(ROOT, 'templates', 'AGENTS.md'), 'utf8')
  assert.ok(!map.includes('docs/JOURNAL.md'), 'карта снова ссылается на docs/JOURNAL.md')
  assert.ok(map.includes('.agents/journal'), 'карта должна называть настоящий журнал')
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
