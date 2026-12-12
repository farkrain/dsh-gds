/**
 * Живые настройки: то, что меняется без перезапуска.
 *
 * Зачем отдельно от `config.mjs`: конфигурация профиля читается один раз при
 * активации, и тумблер на странице настроек, меняющий её, применялся бы
 * только после перезагрузки — то есть «тумблеры не работают». Здесь то, что
 * можно менять на ходу, и то, что действительно переключается сразу.
 *
 * Что живёт здесь:
 *   guards    — включённость каждого правила; guard читает флаг при вызове;
 *   models    — localFirst: маршрутизация спрашивает его при каждом решении.
 *
 * Что здесь не живёт намеренно: секция промта, скиллы, инструменты, команды.
 * Они регистрируются один раз и снимаются только перезагрузкой плагина.
 * Страница показывает их состояние и честно пишет «применится после
 * перезагрузки», а не делает вид, что переключила.
 *
 * Хранение: файл в каталоге состояния плагина (`$DSH_HOME/state/dsh-era`),
 * а не в пакете. Запись внутри пакета вызывала перезагрузку HMR — это уже
 * случалось с журналом.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Ключи правил, которые можно переключать на ходу. */
export const LIVE_GUARDS = [
  'godotInShell',
  'relativeGodotPath',
  'gitPush',
  'migrateAlpha',
  'dsgsInit',
  'archiveWrite',
  'codeWithoutPlan',
]

/** Названия правил по-русски и что они запрещают. */
export const GUARD_TITLES = {
  godotInShell: { title: 'Godot через shell', what: 'Запуск движка мимо godot_*: песочница даёт signal 11' },
  relativeGodotPath: { title: 'Относительный путь к проекту', what: 'Относительный путь даёт пустой вывод' },
  gitPush: { title: 'git push', what: 'Выкладка — только через /deploy, не вручную' },
  migrateAlpha: { title: 'Миграции на альфе', what: 'Переписывание схемы без решения владельца' },
  dsgsInit: { title: 'Запуск DSGS-init', what: 'Старый фреймворк не должен перезаписывать структуру' },
  archiveWrite: { title: 'Запись в архив', what: 'Архив только для чтения' },
  codeWithoutPlan: { title: 'Код без плана', what: 'Правка кода без задачи в плане' },
}

/** Пустое живое состояние: всё как в конфигурации. */
export function emptyLive() {
  return { guards: {}, models: {}, updated: '' }
}

/**
 * Читает живое состояние с диска.
 *
 * Отсутствие файла — не ошибка: значит ничего не переключали вручную.
 * Битый файл тоже не роняет плагин: лучше вернуться к конфигурации, чем
 * не запуститься из-за одной испорченной строки.
 */
export function readLive(path) {
  if (typeof path !== 'string' || path === '' || !existsSync(path)) return emptyLive()
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return emptyLive()
    return {
      guards: parsed.guards !== null && typeof parsed.guards === 'object' ? parsed.guards : {},
      models: parsed.models !== null && typeof parsed.models === 'object' ? parsed.models : {},
      updated: typeof parsed.updated === 'string' ? parsed.updated : '',
    }
  } catch {
    return emptyLive()
  }
}

/** Пишет живое состояние. */
export function writeLive(path, live) {
  const payload = { ...live, updated: new Date().toISOString() }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

/**
 * Сводит конфигурацию и живое состояние.
 *
 * Живое важнее: если человек выключил правило на странице, оно выключено,
 * даже если в конфигурации профиля написано `true`. Иначе тумблер выглядел
 * бы рабочим, а поведение не менялось.
 */
export function effectiveGuards(cfg, live) {
  const base = cfg?.guards ?? {}
  const result = {}
  for (const key of LIVE_GUARDS) {
    const fromConfig = base[key] === true
    const override = live?.guards?.[key]
    result[key] = typeof override === 'boolean' ? override : fromConfig
  }
  return result
}

/** Живой флаг маршрутизации. */
export function effectiveLocalFirst(cfg, live) {
  const override = live?.models?.localFirst
  if (typeof override === 'boolean') return override
  return cfg?.models?.localFirst !== false
}

/**
 * Переключает правило.
 * Возвращает `{ ok, live, reason }`; при неизвестном ключе не пишет ничего.
 */
export function toggleGuard(live, key, value) {
  if (!LIVE_GUARDS.includes(key)) {
    return { ok: false, live, reason: `неизвестное правило: ${key}` }
  }
  if (typeof value !== 'boolean') {
    return { ok: false, live, reason: `значение должно быть true или false, получено: ${typeof value}` }
  }
  return {
    ok: true,
    live: { ...live, guards: { ...(live.guards ?? {}), [key]: value } },
    reason: '',
  }
}

/** Переключает localFirst. */
export function toggleLocalFirst(live, value) {
  if (typeof value !== 'boolean') {
    return { ok: false, live, reason: `значение должно быть true или false` }
  }
  return { ok: true, live: { ...live, models: { ...(live.models ?? {}), localFirst: value } }, reason: '' }
}

/** Путь к файлу живого состояния. */
export function liveFile(stateDir) {
  return join(stateDir, 'live.json')
}
