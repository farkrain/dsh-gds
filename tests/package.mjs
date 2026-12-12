/**
 * Проверка целостности пакета: манифест, локаль, патч, кодировка.
 *
 * Зачем отдельный файл: смоук-тест проверяет логику, а этот — то, из-за чего
 * плагин вообще не загрузится. Один раз уже случилось: PowerShell записал
 * package.json с BOM, и DSH показал пакет как `missing` с ошибкой
 * «Unexpected token '﻿'», а плагин молча не активировался.
 *
 * Запуск: node tests/package.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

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

/** Все текстовые файлы пакета, кроме .git и state. */
function textFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'state' || entry.name === 'node_modules') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) textFiles(full, acc)
    else if (/\.(mjs|js|json|md|ya?ml|svg)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

const files = textFiles(ROOT)

check('в пакете есть файлы для проверки', () => {
  assert.ok(files.length >= 10, `найдено ${files.length}`)
})

check('ни один текстовый файл не начинается с BOM', () => {
  for (const file of files) {
    const bytes = readFileSync(file)
    const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    assert.ok(!bom, `BOM в ${relative(ROOT, file)}`)
  }
})

check('ни один файл не содержит CRLF', () => {
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('\r\n'), `CRLF в ${relative(ROOT, file)}`)
  }
})

check('все файлы заканчиваются переводом строки', () => {
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    assert.ok(text.endsWith('\n'), `нет завершающего LF: ${relative(ROOT, file)}`)
  }
})

check('package.json читается и содержит нужные поля', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-gds')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.files.includes('skills/'), 'каталог skills должен попадать в пакет')
  assert.ok(pkg.files.includes('rules/'), 'каталог rules должен попадать в пакет')
  assert.ok(pkg.files.includes('tools/'), 'каталог tools должен попадать в пакет')
  assert.ok(pkg.files.includes('templates/'), 'каталог templates должен попадать в пакет')
})

check('скилл init ссылается на существующий скрипт', () => {
  const skill = readFileSync(join(ROOT, 'skills/init/SKILL.md'), 'utf8')
  // Путь берётся из `home.txt`, который пишет плагин: зашитый путь работал бы
  // только у одной установки, а репозиторий публичный.
  assert.ok(skill.includes('state\\dsh-gds\\home.txt'), 'скилл не читает путь к плагину')
  const match = skill.match(/\$gds\\tools\\([\w.-]+\.mjs)/)
  assert.ok(match !== null, 'в скилле нет пути к скрипту')
  assert.ok(match[1].endsWith('gds-init.mjs'), `неожиданный скрипт: ${match[1]}`)
})

check('ни один скилл не содержит абсолютного пути к плагину', () => {
  // Скилл с зашитым `E:\dsh-gds\...` работает только у того, кто поставил
  // плагин именно туда. Клонировал в другое место — скилл зовёт
  // несуществующий файл, и это выясняется в момент вызова.
  for (const entry of readdirSync(join(ROOT, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = readFileSync(join(ROOT, 'skills', entry.name, 'SKILL.md'), 'utf8')
    const hard = text.match(/[A-Za-z]:\\\\?[\w\\/-]*dsh-gds/g)
    assert.equal(hard, null, `${entry.name} содержит абсолютный путь: ${hard?.[0] ?? ''}`)
  }
})

check('скрипт инициализации лежит там, где его ждёт скилл', () => {
  const script = join(ROOT, 'tools/gds-init.mjs')
  assert.ok(statSync(script).size > 1000, 'скрипт подозрительно мал')
  const text = readFileSync(script, 'utf8')
  assert.ok(text.includes('--target'), 'скрипт не принимает --target')
  assert.ok(text.includes('--from'), 'скрипт не принимает --from')
  assert.ok(text.includes('--check'), 'скрипт не принимает --check')
})

check('в каталоге skills нет двух скиллов с одним именем', () => {
  const names = []
  for (const entry of readdirSync(join(ROOT, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = readFileSync(join(ROOT, 'skills', entry.name, 'SKILL.md'), 'utf8')
    const name = text.match(/^name:\s*(.+)$/m)
    if (name) names.push(name[1].trim())
  }
  assert.equal(new Set(names).size, names.length, `дубли имён: ${names.join(', ')}`)
})

check('скиллов ровно пять — как в §7 ТЗ', () => {
  // Каталог скиллов стоит токенов на каждом запросе: цель §19 — ~450 токенов
  // на пять штук. Шестой скилл — это уже не «пять по ТЗ», а решение, которое
  // надо принять осознанно.
  const dirs = readdirSync(join(ROOT, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  assert.deepEqual(dirs, ['dashboard', 'godot-workflow', 'init', 'sprint-plan', 'ui-check'])
})

check('каждый скилл ссылается только на существующие скрипты', () => {
  // Скилл с путём к удалённому скрипту выглядит рабочим и молча падает при
  // первом вызове — в момент, когда человек уже рассчитывает на результат.
  for (const entry of readdirSync(join(ROOT, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = readFileSync(join(ROOT, 'skills', entry.name, 'SKILL.md'), 'utf8')
    for (const match of text.matchAll(/\$gds\\tools\\([\w.-]+\.mjs)/g)) {
      const relative = `tools/${match[1]}`
      assert.ok(existsSync(join(ROOT, relative)), `${entry.name} ссылается на ${relative}, которого нет`)
    }
  }
})

check('каждый скилл называет инструменты, которые у плагина есть', () => {
  // Скилл `ui-check` в прежнем каркасе ссылался на `godot_run_project` и
  // `godot_run_headless` — таких инструментов у нас нет: они называются
  // `godot_run` и `godot_headless`. Инструкция, которая зовёт несуществующий
  // инструмент, стоит дороже отсутствующей.
  const known = new Set([
    'godot_run',
    'godot_headless',
    'godot_screenshot',
    'godot_eval',
    'godot_stop',
    'godot_export',
    'godot_check',
  ])
  const legacy = ['godot_run_project', 'godot_run_headless', 'godot_bridge', 'godot_inspect']
  for (const entry of readdirSync(join(ROOT, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const text = readFileSync(join(ROOT, 'skills', entry.name, 'SKILL.md'), 'utf8')
    for (const name of legacy) {
      assert.ok(!text.includes(name), `${entry.name} ссылается на несуществующий ${name}`)
    }
    for (const match of text.matchAll(/\bgodot_[a-z_]+/g)) {
      assert.ok(known.has(match[0]), `${entry.name} зовёт неизвестный ${match[0]}`)
    }
  }
})

check('кириллица в манифесте читается, а не превращена в мохнатость', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.ok(pkg.description.includes('Рабочая среда'), 'описание повреждено')
  assert.ok(!pkg.description.includes('Р°'), 'описание в мохнатости')
})

check('локаль ru и en описывают плагин', () => {
  const ru = JSON.parse(readFileSync(join(ROOT, 'locale/ru.json'), 'utf8'))
  const en = JSON.parse(readFileSync(join(ROOT, 'locale/en.json'), 'utf8'))
  assert.ok(ru.meta.title.length > 3)
  assert.ok(ru.meta.description.length > 20)
  assert.ok(en.meta.title.length > 3)
  assert.ok(en.meta.description.length > 20)
})

check('подробная страница плагина существует', () => {
  const detail = join(ROOT, 'docs/DETAIL.md')
  assert.ok(statSync(detail).size > 500)
})

check('иконка существует и является SVG', () => {
  const icon = readFileSync(join(ROOT, 'icon.svg'), 'utf8')
  assert.ok(icon.includes('<svg'))
})

check('патч профиля описывает одну строку dsh-gds', () => {
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.ok(patch.includes('id: dsh-gds'))
  assert.ok(patch.includes('name: dsh-gds'))
})

check('ядро правил не пусто и укладывается в лимит', () => {
  const text = readFileSync(join(ROOT, 'rules/core.md'), 'utf8').trim()
  assert.ok(text.length > 500, 'ядро подозрительно короткое')
  assert.ok(text.length <= 8000, `ядро ${text.length} символов — больше лимита 8000`)
})

check('скилл godot-workflow на русском и без чужих путей', () => {
  const text = readFileSync(join(ROOT, 'skills/godot-workflow/SKILL.md'), 'utf8')
  assert.ok(text.includes('Рабочий процесс'))
  assert.ok(!/[\u4e00-\u9fff]/.test(text), 'в скилле китайский текст')
  assert.ok(!text.includes('/home/atlaslinux'), 'в скилле путь чужой машины')
})

check('в коде нет забытых console.log', () => {
  const code = readFileSync(join(ROOT, 'plugin/index.mjs'), 'utf8')
  assert.ok(!code.includes('console.log('), 'в плагине остался console.log')
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
