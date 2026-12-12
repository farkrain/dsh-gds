/**
 * Откат установки плагина: вернуть профиль в состояние «без dsh-gds».
 *
 * ПОЧЕМУ ТОЧЕЧНЫЙ, А НЕ «ВОССТАНОВИТЬ КОПИЮ ФАЙЛА». Соблазн простой: снять
 * копию `package.json` до установки и положить её обратно при откате. Но
 * между установкой и откатом человек меняет профиль — добавляет плагины,
 * правит модель, настраивает тему. Восстановление старой копии молча сотрёт
 * всё это: откат одной вещи станет потерей пяти.
 *
 * Поэтому откат трогает ровно своё:
 *   1. строку `dsh-gds` в `dependencies` файла `package.json`;
 *   2. строку `dsh-gds` в списке `dsh.profile.bundles`;
 *   3. блок `- id: dsh-gds` в `cordis.patch.yml` (настройки плагина).
 *
 * Всё остальное остаётся как было, включая правки, сделанные после установки.
 *
 * ЧЕГО ОТКАТ НЕ ДЕЛАЕТ:
 *   • не удаляет сам пакет `E:\dsh-gds` — это отдельный git-репозиторий с
 *     историей, и решение обратимо, пока пакет на месте;
 *   • не удаляет `$DSH_HOME/state/dsh-gds` — там журнал работы, он пригодится
 *     и после отката;
 *   • не трогает файлы проекта. Рабочая папка проекта к плагину не относится.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dshHome } from './state.mjs'

/** Имя пакета — единственное место, где оно записано для отката. */
export const PACKAGE_NAME = 'dsh-gds'

/** Каталог снимков профиля перед откатом: рядом с состоянием плагина. */
export function backupDir(home = dshHome()) {
  return join(home, 'state', 'dsh-gds', 'rollback')
}

/**
 * Каталог профиля. По умолчанию `desktop` — единственный профиль этой
 * установки; имя можно задать явно, чтобы откат проверялся на копии.
 */
export function profileDir(name = 'desktop', home = dshHome()) {
  return join(home, 'profiles', name)
}

/** Читает профиль: два файла и разобранный `package.json`. */
export function readProfile(dir) {
  const packagePath = join(dir, 'package.json')
  const patchPath = join(dir, 'cordis.patch.yml')

  let packageText = ''
  let packageJson = null
  let packageError = ''
  try {
    packageText = readFileSync(packagePath, 'utf8')
    packageJson = JSON.parse(packageText.replace(/^\uFEFF/, ''))
  } catch (error) {
    packageError = error instanceof Error ? error.message : String(error)
  }

  let patchText = ''
  let patchError = ''
  try {
    patchText = readFileSync(patchPath, 'utf8')
  } catch (error) {
    patchError = error instanceof Error ? error.message : String(error)
  }

  return { dir, packagePath, patchPath, packageText, packageJson, packageError, patchText, patchError }
}

/**
 * Разбивает патч на блоки по строкам `- id:`.
 *
 * Разбор на уровне **текста**, а не YAML: откат должен сохранить комментарии
 * и порядок чужих строк. Разобрать и собрать заново — значит потерять
 * комментарии, то есть объяснения, зачем эти строки стоят.
 */
export function splitPatchRows(text) {
  const source = String(text ?? '')
  if (source.trim() === '') return { header: '', rows: [] }

  const parts = source.split(/^(?=- id: )/m)
  const header = parts.length > 0 && !parts[0].startsWith('- id: ') ? parts[0] : ''
  const rows = []
  for (const part of parts) {
    if (!part.startsWith('- id: ')) continue
    const match = /^- id: (\S+)/.exec(part)
    rows.push({ id: match === null ? '' : match[1], text: part })
  }
  return { header, rows }
}

/** Собирает патч обратно из шапки и оставшихся блоков. */
export function joinPatchRows(header, rows) {
  return `${header}${rows.map((row) => row.text).join('')}`
}

/**
 * Что изменится при откате. Ничего не пишет.
 *
 * Возвращает и то, что будет убрано, и причину молчания, если убирать нечего:
 * «откат не нужен» и «откат не смог» — разные ответы.
 */
export function planRollback(dir) {
  const profile = readProfile(dir)
  const plan = {
    dir,
    packagePath: profile.packagePath,
    patchPath: profile.patchPath,
    problems: [],
    removeDependency: false,
    removeBundle: false,
    removePatchIds: [],
    keep: [],
  }

  if (profile.packageError !== '') {
    plan.problems.push(`package.json не прочитан: ${profile.packageError}`)
  } else {
    const dependencies = profile.packageJson?.dependencies ?? {}
    plan.removeDependency = Object.prototype.hasOwnProperty.call(dependencies, PACKAGE_NAME)

    const bundles = profile.packageJson?.dsh?.profile?.bundles ?? []
    plan.removeBundle = Array.isArray(bundles) && bundles.includes(PACKAGE_NAME)
  }

  if (profile.patchError !== '') {
    plan.problems.push(`cordis.patch.yml не прочитан: ${profile.patchError}`)
  } else {
    const { rows } = splitPatchRows(profile.patchText)
    // Убираем строки, которые завёл плагин: `dsh-gds` и пресет `era`.
    // Пресет объявлен в патче бандла, но строка-переопределение могла быть
    // записана в профиль — тогда она тоже наша.
    for (const row of rows) {
      if (row.id === PACKAGE_NAME || row.id === 'preset-era') plan.removePatchIds.push(row.id)
    }
  }

  // Что остаётся и почему: это часть ответа, а не украшение.
  const dependencies = Object.keys(profile.packageJson?.dependencies ?? {}).filter((name) => name !== PACKAGE_NAME)
  plan.keep = dependencies

  plan.needed =
    plan.removeDependency || plan.removeBundle || plan.removePatchIds.length > 0

  return plan
}

/**
 * Убирает строку из `dependencies` и из списка бандлов, сохраняя порядок
 * остальных и форматирование файла (два пробела, перевод строки в конце).
 */
export function stripPackageJson(text) {
  const source = String(text ?? '')
  const data = JSON.parse(source.replace(/^\uFEFF/, ''))

  if (data.dependencies !== undefined && typeof data.dependencies === 'object') {
    delete data.dependencies[PACKAGE_NAME]
  }
  const bundles = data.dsh?.profile?.bundles
  if (Array.isArray(bundles)) {
    data.dsh.profile.bundles = bundles.filter((name) => name !== PACKAGE_NAME)
  }

  // JSON.stringify с двумя пробелами — то же форматирование, что у файла
  // профиля; перевод строки в конце нужен для git и для редакторов.
  return `${JSON.stringify(data, null, 2)}\n`
}

/**
 * Выполняет откат. Перед изменением оба файла копируются в `rollback/`,
 * чтобы откат отката тоже был возможен.
 */
export function rollbackProfile(dir, options = {}) {
  const plan = planRollback(dir)
  if (plan.problems.length > 0) {
    return { ok: false, problems: plan.problems, removed: [], backups: [] }
  }
  if (!plan.needed) {
    return { ok: true, nothing: true, removed: [], backups: [] }
  }

  const backups = []
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = options.backupDir ?? backupDir()
  try {
    mkdirSync(backup, { recursive: true })
    for (const [name, path] of [
      ['package.json', plan.packagePath],
      ['cordis.patch.yml', plan.patchPath],
    ]) {
      if (!existsSync(path)) continue
      const target = join(backup, `${name}.before-rollback-${stamp}`)
      copyFileSync(path, target)
      backups.push(target)
    }
  } catch {
    // Копия не удалась — дальше не идём: откат без копии необратим.
    return { ok: false, problems: ['не удалось снять копию профиля: откат отменён'], removed: [], backups }
  }

  const removed = []

  if (plan.removeDependency || plan.removeBundle) {
    try {
      const profile = readProfile(dir)
      writeFileSync(plan.packagePath, stripPackageJson(profile.packageText), 'utf8')
      if (plan.removeDependency) removed.push('package.json: dependencies.dsh-gds')
      if (plan.removeBundle) removed.push('package.json: dsh.profile.bundles[].dsh-gds')
    } catch (error) {
      return {
        ok: false,
        problems: [`package.json не записан: ${error instanceof Error ? error.message : String(error)}`],
        removed,
        backups,
      }
    }
  }

  if (plan.removePatchIds.length > 0) {
    try {
      const profile = readProfile(dir)
      const { header, rows } = splitPatchRows(profile.patchText)
      const kept = rows.filter((row) => !plan.removePatchIds.includes(row.id))
      writeFileSync(plan.patchPath, joinPatchRows(header, kept), 'utf8')
      for (const id of plan.removePatchIds) removed.push(`cordis.patch.yml: - id: ${id}`)
    } catch (error) {
      return {
        ok: false,
        problems: [`cordis.patch.yml не записан: ${error instanceof Error ? error.message : String(error)}`],
        removed,
        backups,
      }
    }
  }

  return { ok: true, nothing: false, removed, backups, dir }
}

/**
 * Что откат **не** делает, хотя мог бы.
 *
 * Возвращается в отчёт, чтобы человек видел границу: после отката профиль
 * чист, но пакет, журнал и файлы проекта остаются на месте — их убирают
 * отдельно и осознанно.
 */
export function rollbackBoundaries() {
  return [
    'пакет E:\\dsh-gds остаётся: это отдельный репозиторий с историей',
    'журнал $DSH_HOME/state/dsh-gds остаётся: в нём история работы',
    'файлы проекта не трогаются: рабочая папка к плагину не относится',
    'другие плагины профиля остаются, даже добавленные после установки',
  ]
}
