/**
 * Учёт частоты использования инструментов и скиллов.
 *
 * Зачем: вкладка «Возможности» показывает тумблеры и частоту за 30 дней, чтобы
 * решение «это нужно или нет» опиралось на числа, а не на ощущение. Без
 * частоты список возможностей — просто список.
 *
 * Хранение: один JSON в каталоге состояния плагина. Не в пакете: запись
 * внутри пакета вызывала перезагрузку HMR — это уже случалось с журналом.
 *
 * Запись с задержкой: `tools/result` приходит на каждый вызов, и писать файл
 * на каждый — лишние обращения к диску. Копим в памяти и сбрасываем раз в
 * `flushMs` и при выгрузке плагина.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Сколько дней хранится история по дням. */
export const WINDOW_DAYS = 30

/** Задержка записи на диск. */
const FLUSH_MS = 15000

/** Пустая статистика. */
export function emptyUsage() {
  return { tools: {}, skills: {}, since: new Date().toISOString().slice(0, 10) }
}

/**
 * Читает статистику. Битый файл не роняет плагин: статистика — не то,
 * ради чего стоит не запуститься.
 */
export function readUsage(path) {
  // Пустой путь — не ошибка: страница может быть вызвана без файла статистики.
  // existsSync(undefined) в новых версиях Node даёт предупреждение, поэтому
  // проверяем тип, а не только существование.
  if (typeof path !== 'string' || path === '' || !existsSync(path)) return emptyUsage()
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return emptyUsage()
    return {
      tools: parsed.tools !== null && typeof parsed.tools === 'object' ? parsed.tools : {},
      skills: parsed.skills !== null && typeof parsed.skills === 'object' ? parsed.skills : {},
      since: typeof parsed.since === 'string' ? parsed.since : new Date().toISOString().slice(0, 10),
    }
  } catch {
    return emptyUsage()
  }
}

/** Пишет статистику. */
export function writeUsage(path, usage) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(usage, null, 2)}\n`, 'utf8')
  return usage
}

/** Сегодняшняя дата. */
function today() {
  return new Date().toISOString().slice(0, 10)
}

/**
 * Отмечает одно использование.
 *
 * Считаем по дням, а не одним числом: «12 раз за всё время» не отвечает на
 * вопрос «нужно ли это сейчас». По дням видно и всплеск, и забвение.
 */
export function markUsage(usage, kind, name, date = today()) {
  if (kind !== 'tools' && kind !== 'skills') return usage
  if (typeof name !== 'string' || name === '') return usage

  const bucket = usage[kind] ?? {}
  const entry = bucket[name] ?? { total: 0, days: {} }
  entry.total += 1
  entry.days[date] = (entry.days[date] ?? 0) + 1

  // Чистим старое, чтобы файл не рос бесконечно.
  const cutoff = new Date(Date.now() - WINDOW_DAYS * 86400000).toISOString().slice(0, 10)
  for (const day of Object.keys(entry.days)) {
    if (day < cutoff) delete entry.days[day]
  }

  return { ...usage, [kind]: { ...bucket, [name]: entry } }
}

/** Сколько раз использовано за последние `days` дней. */
export function countInWindow(entry, days = WINDOW_DAYS, now = new Date()) {
  if (entry === null || typeof entry !== 'object') return 0
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10)
  let total = 0
  for (const [day, count] of Object.entries(entry.days ?? {})) {
    if (day >= cutoff && typeof count === 'number') total += count
  }
  return total
}

/**
 * Список возможностей с частотой: то, что показывает вкладка.
 * Сортируется по частоте — редкое внизу, где его и видно как кандидата на выключение.
 */
export function usageReport(usage, known, days = WINDOW_DAYS) {
  const rows = []
  for (const [name, meta] of Object.entries(known ?? {})) {
    const entry = usage?.[meta.kind]?.[name] ?? null
    rows.push({
      name,
      kind: meta.kind,
      title: meta.title ?? name,
      enabled: meta.enabled !== false,
      total: entry?.total ?? 0,
      window: countInWindow(entry, days),
      lastDay: lastDay(entry),
    })
  }
  rows.sort((a, b) => b.window - a.window || a.name.localeCompare(b.name))
  return rows
}

/** Последний день использования. */
function lastDay(entry) {
  if (entry === null || typeof entry !== 'object') return ''
  const days = Object.keys(entry.days ?? {}).sort()
  return days.length === 0 ? '' : days[days.length - 1]
}

/**
 * Создаёт счётчик с отложенной записью.
 *
 * Возвращает `{ mark, flush, dispose }`. `dispose` вызывается из эффекта
 * плагина: без него последние секунды статистики терялись бы при выгрузке.
 */
export function makeCounter(path, options = {}) {
  const flushMs = options.flushMs ?? FLUSH_MS
  let usage = readUsage(path)
  let dirty = false
  let timer = null

  const flush = () => {
    if (!dirty) return usage
    dirty = false
    try {
      writeUsage(path, usage)
    } catch {
      /* запись статистики не должна ломать работу */
    }
    return usage
  }

  const schedule = () => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, flushMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  return {
    mark(kind, name) {
      usage = markUsage(usage, kind, name)
      dirty = true
      schedule()
    },
    flush,
    dispose() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      flush()
    },
    snapshot() {
      return usage
    },
  }
}

/** Путь к файлу статистики. */
export function usageFile(stateDir) {
  return join(stateDir, 'usage.json')
}
