/**
 * Откат установки плагина: профиль возвращается в состояние «без dsh-era».
 *
 * Запуск:
 *   node tools/era-rollback.mjs --check [--profile <имя>] [--home <каталог>]
 *   node tools/era-rollback.mjs --restore [--profile <имя>] [--home <каталог>]
 *
 *   --check     показать, что будет убрано, ничего не записывая
 *   --restore   выполнить откат
 *   --profile   имя профиля, по умолчанию `desktop`
 *   --home      корень DSH, по умолчанию `$DSH_HOME` или `~/.dsh`
 *
 * Откат точечный: убирает только строки плагина, чужие настройки не трогает.
 * Почему так — в `plugin/rollback.mjs`.
 */

import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  backupDir,
  planRollback,
  profileDir,
  rollbackBoundaries,
  rollbackProfile,
} from '../plugin/rollback.mjs'
import { dshHome } from '../plugin/state.mjs'

function parseArgs(argv) {
  const out = { profile: 'desktop', home: '', check: false, restore: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--profile' || arg === '-Profile') {
      out.profile = argv[i + 1] ?? 'desktop'
      i += 1
      continue
    }
    if (arg.startsWith('--profile=')) {
      out.profile = arg.slice('--profile='.length)
      continue
    }
    if (arg === '--home' || arg === '-Home') {
      out.home = argv[i + 1] ?? ''
      i += 1
      continue
    }
    if (arg.startsWith('--home=')) {
      out.home = arg.slice('--home='.length)
      continue
    }
    if (arg === '--check' || arg === '-Check') {
      out.check = true
      continue
    }
    if (arg === '--restore' || arg === '-Restore') {
      out.restore = true
    }
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const home = args.home === '' ? dshHome() : resolve(args.home)
  const dir = profileDir(args.profile, home)

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`Профиль не найден: ${dir}`)
    return 2
  }

  const plan = planRollback(dir)
  console.log(`Профиль: ${dir}`)

  if (plan.problems.length > 0) {
    console.log('')
    console.log('Откат невозможен:')
    for (const problem of plan.problems) console.log(`  ! ${problem}`)
    return 1
  }

  if (!plan.needed) {
    console.log('')
    console.log('Плагин не установлен: откатывать нечего.')
    return 0
  }

  console.log('')
  console.log('Будет убрано:')
  if (plan.removeDependency) console.log('  - package.json: dependencies.dsh-era')
  if (plan.removeBundle) console.log('  - package.json: dsh.profile.bundles[]: dsh-era')
  for (const id of plan.removePatchIds) console.log(`  - cordis.patch.yml: - id: ${id}`)

  console.log('')
  console.log(`Останется плагинов профиля: ${plan.keep.length}`)

  if (args.check || !args.restore) {
    console.log('')
    console.log('Это --check: ничего не записано. Выполнить: --restore')
    return 0
  }

  // Копии кладём в тот же `--home`, с которым работаем. Иначе откат на
  // копии профиля писал бы снимки в живой каталог состояния — и следующая
  // настоящая отмена перезаписывала бы чужие снимки.
  const result = rollbackProfile(dir, { backupDir: backupDir(home) })
  if (!result.ok) {
    console.log('')
    console.log('Откат не выполнен:')
    for (const problem of result.problems) console.log(`  ! ${problem}`)
    return 1
  }

  console.log('')
  console.log('Откат выполнен. Убрано:')
  for (const line of result.removed) console.log(`  - ${line}`)
  if (result.backups.length > 0) {
    console.log('')
    console.log('Копии профиля до отката:')
    for (const path of result.backups) console.log(`  ${path}`)
  }

  console.log('')
  console.log('Что осталось намеренно:')
  for (const line of rollbackBoundaries()) console.log(`  · ${line}`)

  console.log('')
  console.log('Дальше: перезапустить DSH, чтобы профиль перечитался без плагина.')
  return 0
}

process.exitCode = main()
