/**
 * Тесты исполнителя: проверка локальной модели и запрет правки кода.
 *
 * ГЛАВНОЕ, ЧТО ПРОВЕРЯЕТСЯ. Агент выполнял задачу облачной моделью и ни разу
 * не обращался к локальной: сервер лежал, обращаться было некуда, и подмена
 * проходила молча. Здесь закреплены две вещи:
 *
 *   1. `executor_ready` видит, что сервер лежит, и пытается его поднять;
 *   2. запрет «код правит исполнитель» отличает код от документа и
 *      срабатывает только для кода.
 *
 * Запуск: node tests/executor.mjs
 */

import assert from 'node:assert/strict'

import { ensureExecutor } from '../plugin/executor.mjs'
import { isBatchScript, launchDetached, waitForServer } from '../plugin/models.mjs'
import { CODE_EXTENSIONS, buildGuards, codePathsInPatch, isCodePath } from '../plugin/guards.mjs'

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

// ── что считается кодом ──────────────────────────────────────────────────────

check('исходники считаются кодом', () => {
  for (const path of ['player.gd', 'Game.cs', 'main.ts', 'app.mjs', 'lib.rs', 'tool.py']) {
    assert.equal(isCodePath(path), true, `${path} должен считаться кодом`)
  }
})

check('документы и данные кодом не считаются', () => {
  // Запрет не должен мешать директору править правила, план и настройки.
  for (const path of ['STATE.md', 'docs/PLAN.md', 'sprint.yaml', 'package.json', 'project.godot']) {
    assert.equal(isCodePath(path), false, `${path} не должен считаться кодом`)
  }
})

check('регистр и путь с пробелами не мешают', () => {
  assert.equal(isCodePath('C:\\Мой проект\\src\\Player.GD'), true)
  assert.equal(isCodePath('  main.mjs  '), true)
})

check('пустое значение — не код', () => {
  assert.equal(isCodePath(''), false)
  assert.equal(isCodePath(undefined), false)
  assert.equal(isCodePath(null), false)
})

check('подстрока не делает файл кодом', () => {
  // `app.mjsx` заканчивается не на `.mjs`: сравнение по концу имени, а не
  // по вхождению.
  assert.equal(isCodePath('app.mjsx'), false)
})

check('расширений в списке не меньше двадцати', () => {
  assert.ok(CODE_EXTENSIONS.length >= 20, `их ${CODE_EXTENSIONS.length}`)
})

// ── пути из патча ────────────────────────────────────────────────────────────

check('apply_patch: находит файл кода в заголовке', () => {
  const patch = ['*** Begin Patch', '*** Update File: src/player.gd', '@@', '- old', '+ new', '*** End Patch'].join('\n')
  assert.deepEqual(codePathsInPatch(patch), ['src/player.gd'])
})

check('apply_patch: документ пропускает', () => {
  const patch = ['*** Begin Patch', '*** Update File: docs/PLAN.md', '@@', '- пусто', '+ текст', '*** End Patch'].join('\n')
  assert.deepEqual(codePathsInPatch(patch), [])
})

check('apply_patch: несколько файлов кода', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: a.gd',
    '*** Add File: b.cs',
    '*** Update File: note.md',
    '*** End Patch',
  ].join('\n')
  assert.deepEqual(codePathsInPatch(patch), ['a.gd', 'b.cs'])
})

check('apply_patch: пустой ввод не падает', () => {
  assert.deepEqual(codePathsInPatch(''), [])
  assert.deepEqual(codePathsInPatch(undefined), [])
})

// ── запрет «код правит исполнитель» ──────────────────────────────────────────

/** Конфигурация с включённым запретом; возвращает его функцию. */
function guardWith(options) {
  const cfg = {
    guards: {
      enabled: true,
      godotInShell: false,
      relativeGodotPath: false,
      gitPush: false,
      migrateAlpha: false,
      dsgsInit: false,
      archiveWrite: false,
      codeWithoutPlan: false,
      codeByDirector: true,
    },
  }
  // Второй аргумент не передаём: тогда guard с выключенным флагом не
  // регистрируется вовсе, и в списке остаётся только нужный.
  const guards = buildGuards(cfg, undefined, options)
  assert.equal(guards.length, 1, `guards: ${guards.length}`)
  return guards[0]
}

function exec(name, filePath, sessionId) {
  return {
    name,
    arguments: { file_path: filePath },
    agent: sessionId === undefined ? undefined : { id: sessionId },
  }
}

check('код без передачи исполнителю запрещён', () => {
  const guard = guardWith({ isDelegated: () => false })
  const reason = guard(exec('write', 'src/player.gd', 's1'))
  assert.equal(typeof reason, 'string')
  assert.ok(reason.includes('executor_ready'), reason)
  assert.ok(reason.includes('src/player.gd'), reason)
})

check('после передачи задачи код разрешён', () => {
  const guard = guardWith({ isDelegated: (id) => id === 's1' })
  assert.equal(guard(exec('write', 'src/player.gd', 's1')), undefined)
})

check('передача в другой сессии не разрешает эту', () => {
  const guard = guardWith({ isDelegated: (id) => id === 's2' })
  assert.equal(typeof guard(exec('edit', 'src/player.gd', 's1')), 'string')
})

check('документ разрешён всегда', () => {
  const guard = guardWith({ isDelegated: () => false })
  assert.equal(guard(exec('write', 'docs/PLAN.md', 's1')), undefined)
})

check('свой каталог плагина разрешён', () => {
  // Правка инструмента разработки — не работа исполнителя над игрой.
  const guard = guardWith({ isDelegated: () => false, isOwnPath: (path) => path.startsWith('C:/plugin/') })
  assert.equal(guard(exec('write', 'C:/plugin/tools.mjs', 's1')), undefined)
})

check('чужой файл кода в том же дереве запрещён', () => {
  const guard = guardWith({ isDelegated: () => false, isOwnPath: (path) => path.startsWith('C:/plugin/') })
  assert.equal(typeof guard(exec('write', 'C:/game/src/player.gd', 's1')), 'string')
})

check('apply_patch по коду запрещён', () => {
  const guard = guardWith({ isDelegated: () => false })
  const reason = guard({
    name: 'apply_patch',
    arguments: { input: '*** Begin Patch\n*** Add File: res://Player.gd\n*** End Patch' },
    agent: { id: 's1' },
  })
  assert.equal(typeof reason, 'string')
})

check('без агента запрет не пропускает', () => {
  // Fail closed: неясная сессия не должна получать открытый доступ к коду.
  const guard = guardWith({ isDelegated: () => true })
  assert.equal(typeof guard(exec('write', 'src/player.gd', undefined)), 'string')
})

check('чтение не относится к запрету', () => {
  const guard = guardWith({ isDelegated: () => false })
  assert.equal(guard({ name: 'read', arguments: { file_path: 'src/player.gd' }, agent: { id: 's1' } }), undefined)
})

check('выключенный флаг ничего не запрещает', () => {
  const cfg = {
    guards: {
      enabled: true,
      godotInShell: false,
      relativeGodotPath: false,
      gitPush: false,
      migrateAlpha: false,
      dsgsInit: false,
      archiveWrite: false,
      codeWithoutPlan: false,
      codeByDirector: true,
    },
  }
  const guards = buildGuards(cfg, () => false, { isDelegated: () => false })
  assert.ok(guards.length > 0)
  for (const guard of guards) {
    assert.equal(guard(exec('write', 'src/player.gd', 's1')), undefined)
  }
})

// ── проверка исполнителя без запуска модели ──────────────────────────────────
//
// Адрес заведомо мёртвый и автозапуск выключен: проверяем, что инструмент
// честно говорит «не готов» и называет причину, а не притворяется успехом.

await (async () => {
  let result = null
  try {
    result = await ensureExecutor({ models: { executor: 'strata-iq3/qwen4-35b-a3b-ud-iq3_xxs', localBaseUrl: '' } })
  } catch (error) {
    result = { ready: false, reason: String(error) }
  }
  check('пустой адрес не считается готовностью', () => {
    assert.equal(result.ready, false)
    assert.ok(result.reason.includes('localBaseUrl'), result.reason)
  })

  let dead = null
  try {
    dead = await ensureExecutor({
      models: {
        executor: 'strata-iq3/qwen4-35b-a3b-ud-iq3_xxs',
        localBaseUrl: 'http://127.0.0.1:9',
        autoStartServer: false,
      },
    })
  } catch (error) {
    dead = { ready: false, reason: String(error) }
  }
  check('лежащий сервер без автозапуска: не готов и объясняет', () => {
    assert.equal(dead.ready, false)
    assert.ok(dead.reason.includes('не поднялась') || dead.reason.includes('автозапуск'), dead.reason)
  })

  check('при отказе инструмент напоминает не подменять молча', () => {
    assert.ok(/подмен/i.test(dead.reason), dead.reason)
  })
})()

// ── запуск через пакетный файл ───────────────────────────────────────────────
//
// Скрипт запуска страты держит окно монитора открытым и заканчивается
// `pause`. Ждать его завершения нельзя: оно наступит, когда человек закроет
// монитор. Поэтому такой файл запускается отвязанно, а готовность
// проверяется по /health.

check('пакетный файл распознаётся', () => {
  assert.equal(isBatchScript('F:/AI/Strata/start-strata-iq3-256k.cmd'), true)
  assert.equal(isBatchScript('C:\\tools\\start.BAT'), true)
  assert.equal(isBatchScript('F:/AI/Strata/strata-model.ps1'), false)
  assert.equal(isBatchScript(''), false)
})

await (async () => {
  let missing = null
  try {
    missing = await launchDetached('C:/нет-такого-файла.cmd')
  } catch (error) {
    missing = { ok: false, output: String(error) }
  }
  check('отсутствующий скрипт не запускается', () => {
    assert.equal(missing.ok, false)
    assert.ok(missing.output.includes('не найден'), missing.output)
  })

  // Мёртвый адрес и короткое ожидание: проверяем, что ожидание вообще
  // заканчивается, а не висит вечно.
  const started = Date.now()
  const status = await waitForServer('http://127.0.0.1:9', 1200)
  const elapsed = Date.now() - started
  check('ожидание сервера заканчивается по времени', () => {
    assert.equal(status.up, false)
    assert.ok(elapsed < 15000, `ждали ${elapsed} мс`)
  })
})()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
