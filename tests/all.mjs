/**
 * Прогон всех проверок плагина одной командой.
 *
 * Запуск: node tests/all.mjs
 * Возвращает код 1, если хоть одна проверка провалена.
 */

import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SUITES = [
  'package.mjs',
  'smoke.mjs',
  'commands.mjs',
  'init-script.mjs',
  'docs.mjs',
  'godot.mjs',
  'sprint.mjs',
  'pending.mjs',
  'memory.mjs',
  'drift.mjs',
  'models.mjs',
  'scan.mjs',
  'settings.mjs',
  'preset.mjs',
  'migrate.mjs',
  'rollback.mjs',
  'lifecycle.mjs',
  'hooks.mjs',
  'dashboard.mjs',
  'g1check.mjs',
'executor.mjs',
]

let failed = 0
for (const suite of SUITES) {
  process.stdout.write(`\n=== ${suite} ===\n`)
  const result = spawnSync(process.execPath, [join(HERE, suite)], { stdio: 'inherit' })
  if (result.status !== 0) {
    failed += 1
    process.stdout.write(`ПРОВАЛ: ${suite}\n`)
  }
}

process.stdout.write(
  failed === 0 ? '\nвсе наборы прошли\n' : `\nнаборов с провалом: ${failed} из ${SUITES.length}\n`,
)
process.exitCode = failed === 0 ? 0 : 1
