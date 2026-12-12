/**
 * Тесты пресета `era` — состава агента для работы над проектом (ТЗ §17, задача 17).
 *
 * Пресет — декларация в `cordis.patch.yml` бандла, а не код. Поэтому
 * проверяется не поведение, а состав: какие дочерние плагины включены, каких
 * нет и почему. Ошибка здесь стоит токенов на каждом запросе и не видна
 * глазами — пресет не печатает ничего.
 *
 * Запуск: node tests/preset.mjs
 */

import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseYaml } from '../plugin/yaml.mjs'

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

const patchText = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
const patch = parseYaml(patchText)

/** Декларация пресета из патча бандла. */
function presetRow() {
  const insert = patch[0]?.insert ?? []
  const row = insert.find((item) => item?.id === 'preset-era')
  assert.ok(row !== undefined, 'в патче нет строки preset-era')
  return row
}

/** Идентификаторы дочерних плагинов, включая вложенные в группы. */
function childIds(plugins) {
  const ids = []
  for (const plugin of plugins ?? []) {
    if (typeof plugin?.id === 'string') ids.push(plugin.id)
    if (Array.isArray(plugin?.config)) ids.push(...childIds(plugin.config))
  }
  return ids
}

/** Имена пакетов, включая вложенные в группы. */
function childNames(plugins) {
  const names = []
  for (const plugin of plugins ?? []) {
    if (typeof plugin?.name === 'string') names.push(plugin.name)
    if (Array.isArray(plugin?.config)) names.push(...childNames(plugin.config))
  }
  return names
}

// ── файл ─────────────────────────────────────────────────────────────────────

check('патч бандла читается разборщиком плагина', () => {
  assert.ok(Array.isArray(patch), 'верхний уровень должен быть списком')
  assert.equal(patch.length, 1)
  assert.equal(patch[0].insert.length, 2, 'ожидались две строки: плагин и пресет')
})

check('патч без BOM и без CRLF', () => {
  assert.notEqual(patchText.charCodeAt(0), 0xfeff, 'BOM ломает загрузчик DSH')
  assert.ok(!patchText.includes('\r\n'), 'CRLF не нужен')
})

check('строка плагина dsh-gds на месте', () => {
  const insert = patch[0].insert
  const row = insert.find((item) => item?.id === 'dsh-gds')
  assert.ok(row !== undefined)
  assert.equal(row.name, 'dsh-gds')
})

// ── пресет: идентичность ─────────────────────────────────────────────────────

check('пресет объявлен с id era', () => {
  const config = presetRow().config
  assert.equal(config.id, 'era')
  assert.equal(presetRow().name, '@deepseek-ai/dsh-agent-preset')
})

check('пресет назван по-русски и описан', () => {
  const config = presetRow().config
  assert.equal(config.name, 'Era')
  assert.ok(typeof config.description === 'string' && config.description.length > 40)
  assert.ok(config.description.includes('Era of the Rift'))
})

check('пресет стоит после всех штатных, но до empty', () => {
  // Штатные: standard 1, ptc 2, minimal 3, cordis 4. Порядок задаёт место
  // в списке выбора, поэтому совпадение с чужим номером — это невидимая
  // глазу неоднозначность.
  const order = presetRow().config.order
  assert.ok(order > 4, `order ${order} пересекается со штатными (1–4)`)
  assert.ok(order < 20, 'empty занимает 20')
})

check('id пресета не совпадает со штатными', () => {
  const id = presetRow().config.id
  for (const taken of ['standard', 'ptc', 'minimal', 'cordis', 'empty']) {
    assert.notEqual(id, taken, `id ${id} занят`)
  }
})

// ── пресет: что убрано ───────────────────────────────────────────────────────

check('нет workflow: ни движка, ни инструмента', () => {
  // 941 токен схемы на каждый запрос, вызовов не было ни одного.
  const names = childNames(presetRow().config.plugins)
  assert.ok(!names.includes('@deepseek-ai/dsh-tool-workflow'), 'tool-workflow не нужен')
  assert.ok(!names.includes('@deepseek-ai/dsh-workflow-ptc'), 'workflow-ptc не нужен')
  assert.ok(!childIds(presetRow().config.plugins).includes('workflow-ptc'))
})

check('нет plugin_manager: плагинами управляет человек через GUI', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(!names.some((name) => name.includes('plugin-manager')))
  assert.ok(!names.some((name) => name.includes('plugin-market')))
})

check('нет bash: машина на Windows', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(!names.includes('@deepseek-ai/dsh-tool-bash'))
})

check('нет скрытых маской инструментов', () => {
  // mcp_probe, working_directory, load_workspace_dependencies приходят из
  // плагинов, которых в пресете нет вовсе — маска остаётся страховкой.
  const names = childNames(presetRow().config.plugins)
  for (const forbidden of ['mcp', 'workspace-files', 'working-directory']) {
    assert.ok(!names.some((name) => name.includes(forbidden)), forbidden)
  }
})

// ── пресет: что оставлено ────────────────────────────────────────────────────

check('есть основа работы: оболочка, файлы, поиск', () => {
  const names = childNames(presetRow().config.plugins)
  for (const required of [
    '@deepseek-ai/dsh-tool-pwsh',
    '@deepseek-ai/dsh-tool-fs',
    '@deepseek-ai/dsh-tool-fs-search',
  ]) {
    assert.ok(names.includes(required), required)
  }
})

check('есть делегирование без workflow', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-tool-subagent'), 'исполнитель')
  assert.ok(names.includes('@deepseek-ai/dsh-tool-subagent'), 'ревьюер с контекстом')
  assert.equal(
    names.filter((name) => name === '@deepseek-ai/dsh-tool-subagent').length,
    2,
    'два инструмента: subagent и subagent_fork',
  )
})

check('суб-агенты выбирают модель: маршрут на локальную', () => {
  const delegation = presetRow().config.plugins.find((plugin) => plugin.id === 'delegation')
  assert.ok(delegation !== undefined)
  const spawn = delegation.config.find((plugin) => plugin.id === 'tool-subagent')
  assert.equal(spawn.config.modelSelection, true)
  assert.equal(spawn.config.modelDiscovery, true)
})

check('есть протокол вопросов и шаги', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-tool-ask-user'))
  assert.ok(names.includes('@deepseek-ai/dsh-tool-todo'))
})

check('есть главный артефакт и документы', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-tool-present'))
  assert.ok(names.includes('@deepseek-ai/dsh-tool-office'))
})

check('есть скиллы: файловая система и инструмент', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-skill-filesystem'))
  assert.ok(names.includes('@deepseek-ai/dsh-tool-skill'))
})

check('есть уплотнение контекста и обрезка результатов', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-compaction-basic'))
  assert.ok(names.includes('@deepseek-ai/dsh-compaction-tool-result-pruner'))
})

check('есть цели и фоновые задачи', () => {
  const names = childNames(presetRow().config.plugins)
  assert.ok(names.includes('@deepseek-ai/dsh-tool-goal'))
  assert.ok(names.includes('@deepseek-ai/dsh-tool-jobs'))
})

check('есть поиск в сети', () => {
  const web = presetRow().config.plugins.find((plugin) => plugin.id === 'tool-web')
  assert.ok(web !== undefined)
  assert.equal(web.config.fetch, true)
})

// ── пресет: персона ──────────────────────────────────────────────────────────

check('персона называет роль директора', () => {
  const persona = presetRow().config.plugins.find((plugin) => plugin.id === 'persona')
  assert.ok(persona !== undefined)
  assert.ok(persona.config.prefix.includes('director'))
  assert.ok(persona.config.prefix.includes('{{model}}'), 'модель подставляется шаблоном')
})

check('персона не пересказывает правила проекта', () => {
  // Правила живут в rules/core.md. Их пересказ здесь был бы вторым
  // источником того же текста — то, от чего избавляемся.
  const prefix = presetRow().config.plugins.find((plugin) => plugin.id === 'persona').config.prefix
  assert.ok(!prefix.includes('русск'), 'правило про язык — в core.md и dsh-russian-lang')
  assert.ok(!prefix.includes('Перед правкой кода'), 'процесс — в core.md')
  assert.ok(prefix.length < 600, `персона ${prefix.length} символов — слишком длинная`)
})

check('персона не в режиме complete: суффикс сохраняется', () => {
  const persona = presetRow().config.plugins.find((plugin) => plugin.id === 'persona')
  assert.notEqual(persona.config.complete, true)
})

// ── итог ─────────────────────────────────────────────────────────────────────

check('состав пресета: 20 дочерних строк', () => {
  assert.equal(presetRow().config.plugins.length, 20)
})

check('ни одна строка не дублируется по id', () => {
  const ids = childIds(presetRow().config.plugins)
  const seen = new Set()
  for (const id of ids) {
    assert.ok(!seen.has(id), `повтор id: ${id}`)
    seen.add(id)
  }
})

// ── пакеты существуют ────────────────────────────────────────────────────────
//
// Опечатка в имени пакета не ломает загрузку всего бандла: DSH оставит
// пресет без этой строки и, возможно, скажет в лог. Но сессия на таком
// пресете будет без инструмента — и это выяснится в работе, а не здесь.
// Поэтому сверяем имена с установленными пакетами.

/** Пакеты, установленные в приложении (app.asar). */
function installedPackages() {
  const names = new Set()
  const candidates = [
    'C:/Users/fark/AppData/Local/Programs/DeepSeek Harness/resources/app.asar',
    process.env.DSH_ASAR ?? '',
  ].filter((path) => path !== '' && existsSync(path))

  for (const asar of candidates) {
    let fd
    try {
      fd = openSync(asar, 'r')
      const head = Buffer.alloc(16)
      readSync(fd, head, 0, 16, 0)
      const headerSize = head.readUInt32LE(4)
      const jsonSize = head.readUInt32LE(12)
      const jsonBuf = Buffer.alloc(jsonSize)
      readSync(fd, jsonBuf, 0, jsonSize, 16)
      const root = JSON.parse(jsonBuf.toString('utf8'))

      const nodeModules = root.files?.dsh?.files?.node_modules
      if (nodeModules === undefined) continue
      for (const [name, child] of Object.entries(nodeModules.files ?? {})) {
        if (name.startsWith('@')) {
          for (const sub of Object.keys(child.files ?? {})) names.add(`${name}/${sub}`)
        } else if (child.files !== undefined) {
          names.add(name)
        }
      }
      break
    } catch {
      /* не прочиталось — проверим следующий путь */
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  return names
}

check('все пакеты пресета установлены', () => {
  const installed = installedPackages()
  if (installed.size === 0) {
    console.log('     (список пакетов недоступен: проверка пропущена)')
    return
  }
  const names = childNames(presetRow().config.plugins).filter((name) => name.startsWith('@'))
  const missing = names.filter((name) => !installed.has(name))
  assert.deepEqual(missing, [], `пакетов нет в установке: ${missing.join(', ')}`)
  assert.ok(names.length >= 20, `пакетов в пресете: ${names.length}`)
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
