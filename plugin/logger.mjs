/**
 * Логгер плагина.
 *
 * Две цели: консоль приложения (для разработки) и файл состояния
 * (для разбора после факта). Файл лежит ВНЕ пакета — см. state.mjs:
 * запись внутрь пакета вызывала перезагрузку плагина через HMR.
 *
 * Ни одна ветка не имеет права бросить исключение: логирование — наблюдение.
 */

import { appendFileSync, statSync, writeFileSync } from 'node:fs'

import { stateFile } from './state.mjs'

/** Предел размера журнала: при превышении файл начинается заново. */
const LOG_MAX_BYTES = 512 * 1024

export function makeLogger(ctx, options = {}) {
  const file = options.file === false ? null : stateFile('plugin.log')

  const write = (level) => (message) => {
    try {
      const sink = ctx && ctx.logger ? ctx.logger : null
      if (sink && typeof sink[level] === 'function') sink[level](`[dsh-era] ${message}`)
    } catch {
      /* консоль недоступна — не повод падать */
    }
    if (file === null) return
    try {
      let size = 0
      try {
        size = statSync(file).size
      } catch {
        size = 0
      }
      const line = `${new Date().toISOString()} ${level} ${message}\n`
      if (size > LOG_MAX_BYTES) writeFileSync(file, line, 'utf8')
      else appendFileSync(file, line, 'utf8')
    } catch {
      /* файл недоступен — не повод падать */
    }
  }

  return {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    debug: write('debug'),
    file,
  }
}
