/**
 * Тесты Godot-слоя: поиск движка, пути, автолоад, транспорт.
 *
 * Живой запуск движка здесь не проверяется — это делается отдельно, потому
 * что требует установленного Godot и занимает секунды. Здесь — всё, что
 * можно проверить без него: разбор путей, установка и снятие автолоада,
 * поведение при недоступном порте.
 *
 * Запуск: node tests/godot.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  findEngine,
  installAutoload,
  isAbsolutePath,
  isGodotProject,
  probe,
  removeAutoload,
  resolveProjectPath,
  sendCommand,
  sessionCwd,
  tail,
} from '../plugin/godot.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BRIDGE = join(ROOT, 'godot', 'era_bridge.gd')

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

const tmp = mkdtempSync(join(tmpdir(), 'dsh-era-godot-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

/** Готовит каталог с минимальным project.godot. */
function makeProject(name, content) {
  const dir = join(tmp, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'project.godot'), content ?? 'config_version=5\n\n[application]\n\nconfig/name="t"\n', 'utf8')
  return dir
}

// ── пути ─────────────────────────────────────────────────────────────────────

await check('isAbsolutePath: Windows, UNC и POSIX', () => {
  assert.equal(isAbsolutePath('E:\\Проект'), true)
  assert.equal(isAbsolutePath('C:/Проект'), true)
  assert.equal(isAbsolutePath('\\\\сервер\\папка'), true)
  assert.equal(isAbsolutePath('/home/user'), true)
  assert.equal(isAbsolutePath('проект'), false)
  assert.equal(isAbsolutePath('./проект'), false)
  assert.equal(isAbsolutePath(''), false)
})

await check('resolveProjectPath: абсолютный путь проходит', () => {
  const result = resolveProjectPath('E:\\Проект', {}, '')
  assert.ok(result !== null)
  assert.equal(result, 'E:\\Проект')
})

await check('resolveProjectPath: относительный путь отклоняется', () => {
  assert.equal(resolveProjectPath('проект', {}, ''), null)
  assert.equal(resolveProjectPath('.', {}, ''), null)
})

await check('resolveProjectPath: берёт каталог сессии, если аргумента нет', () => {
  const invocation = { agent: { session: { header: { cwd: 'E:\\ИзСессии' } } } }
  assert.equal(resolveProjectPath('', invocation, ''), 'E:\\ИзСессии')
})

await check('resolveProjectPath: конфигурация важнее сессии', () => {
  const invocation = { agent: { session: { header: { cwd: 'E:\\ИзСессии' } } } }
  assert.equal(resolveProjectPath('', invocation, 'E:\\ИзКонфига'), 'E:\\ИзКонфига')
})

await check('resolveProjectPath: аргумент важнее конфигурации', () => {
  const invocation = { agent: { session: { header: { cwd: 'E:\\ИзСессии' } } } }
  assert.equal(resolveProjectPath('E:\\Аргумент', invocation, 'E:\\ИзКонфига'), 'E:\\Аргумент')
})

await check('sessionCwd: без агента — null', () => {
  assert.equal(sessionCwd({}), null)
  assert.equal(sessionCwd({ agent: {} }), null)
  assert.equal(sessionCwd({ agent: { session: { header: { cwd: '  ' } } } }), null)
})

// ── движок ───────────────────────────────────────────────────────────────────

await check('findEngine: настроенный путь принимается', () => {
  const dir = makeProject('engine')
  const exe = join(dir, 'godot.exe')
  writeFileSync(exe, '', 'utf8')
  assert.equal(findEngine(exe), exe)
})

await check('findEngine: пустая настройка не принимается', () => {
  // Либо найден известный путь, либо null — но не пустая строка.
  const result = findEngine('')
  assert.ok(result === null || result.length > 0)
})

// ── проект ───────────────────────────────────────────────────────────────────

await check('isGodotProject: различает проект и пустой каталог', () => {
  assert.equal(isGodotProject(makeProject('godot-ok')), true)
  const empty = join(tmp, 'empty-dir')
  mkdirSync(empty, { recursive: true })
  assert.equal(isGodotProject(empty), false)
  assert.equal(isGodotProject(join(tmp, 'нет-такого')), false)
})

// ── автолоад ─────────────────────────────────────────────────────────────────

await check('installAutoload: копирует скрипт и дописывает секцию', () => {
  const dir = makeProject('autoload-new')
  const state = installAutoload(dir, BRIDGE)
  assert.equal(state.installed, true)
  assert.ok(existsSync(join(dir, 'era_bridge.gd')))
  const text = readFileSync(join(dir, 'project.godot'), 'utf8')
  assert.ok(text.includes('[autoload]'))
  assert.ok(text.includes('EraBridge="*res://era_bridge.gd"'))
  assert.ok(existsSync(state.backupPath), 'должна остаться копия исходника')
})

await check('installAutoload: дописывает в существующую секцию', () => {
  const dir = makeProject('autoload-existing', 'config_version=5\n\n[autoload]\n\nOther="*res://other.gd"\n')
  installAutoload(dir, BRIDGE)
  const text = readFileSync(join(dir, 'project.godot'), 'utf8')
  assert.ok(text.includes('Other="*res://other.gd"'), 'чужой автолоад не должен пострадать')
  assert.ok(text.includes('EraBridge="*res://era_bridge.gd"'))
  const otherIndex = text.indexOf('Other=')
  const eraIndex = text.indexOf('EraBridge=')
  assert.ok(otherIndex < eraIndex)
})

await check('installAutoload: повторная установка не дублирует строку', () => {
  const dir = makeProject('autoload-twice')
  installAutoload(dir, BRIDGE)
  const second = installAutoload(dir, BRIDGE)
  assert.equal(second.installed, false)
  const text = readFileSync(join(dir, 'project.godot'), 'utf8')
  const count = (text.match(/EraBridge=/g) ?? []).length
  assert.equal(count, 1)
})

await check('removeAutoload: возвращает проект в исходное состояние', () => {
  const dir = makeProject('autoload-remove')
  const original = readFileSync(join(dir, 'project.godot'), 'utf8')
  const state = installAutoload(dir, BRIDGE)
  assert.notEqual(readFileSync(join(dir, 'project.godot'), 'utf8'), original)
  const removed = removeAutoload(state)
  assert.equal(removed, true)
  assert.equal(readFileSync(join(dir, 'project.godot'), 'utf8'), original)
  assert.ok(!existsSync(join(dir, 'era_bridge.gd')), 'скрипт моста должен быть убран')
})

await check('removeAutoload: чужой автолоад не откатывает', () => {
  const dir = makeProject('autoload-foreign')
  const text = 'config_version=5\n\n[autoload]\n\nOther="*res://other.gd"\n'
  writeFileSync(join(dir, 'project.godot'), text, 'utf8')
  const removed = removeAutoload({ installed: false, projectFile: join(dir, 'project.godot') })
  assert.equal(removed, false)
  assert.equal(readFileSync(join(dir, 'project.godot'), 'utf8'), text)
})

await check('removeAutoload: без состояния не бросает', () => {
  assert.equal(removeAutoload(null), false)
  assert.equal(removeAutoload(undefined), false)
})

// ── транспорт ────────────────────────────────────────────────────────────────

await check('probe: на закрытом порте возвращает false', async () => {
  const alive = await probe(59999, 800)
  assert.equal(alive, false)
})

await check('sendCommand: на закрытом порте возвращает ошибку, а не бросает', async () => {
  const response = await sendCommand(59999, { cmd: 'ping' }, 800)
  assert.equal(response.ok, false)
  assert.ok(typeof response.error === 'string')
})

await check('tail: короткий текст не меняется', () => {
  assert.equal(tail('коротко'), 'коротко')
  assert.equal(tail(''), '')
})

await check('tail: длинный текст обрезается с конца', () => {
  const long = 'a'.repeat(100)
  const result = tail(long, 10)
  assert.ok(result.startsWith('…'))
  assert.ok(result.endsWith('a'))
  assert.equal(result.length, 11)
})

// ── GDScript-файлы ───────────────────────────────────────────────────────────

await check('скрипт моста существует и содержит все команды', () => {
  const text = readFileSync(BRIDGE, 'utf8')
  for (const command of ['ping', 'screenshot', 'eval', 'tree', 'node', 'property', 'input', 'quit']) {
    assert.ok(text.includes(`"${command}"`), `нет команды ${command}`)
  }
})

await check('в скрипте моста нет конфликта имён с виртуальными методами', () => {
  const text = readFileSync(BRIDGE, 'utf8')
  // `_input` — виртуальный метод Node с другой сигнатурой; совпадение имени
  // ломает компиляцию, это уже случалось.
  assert.ok(!/^func _input\(/m.test(text), 'нельзя объявлять _input(payload)')
  assert.ok(!/^func _process\(/m.test(text) || /^func _process\(_delta: float\)/m.test(text))
})

await check('headless-скрипт печатает машинный результат', () => {
  const text = readFileSync(join(ROOT, 'godot', 'era_headless.gd'), 'utf8')
  assert.ok(text.includes('ERA_RESULT:'))
  assert.ok(text.includes('--era-mode='))
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
