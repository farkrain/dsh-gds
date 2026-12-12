/**
 * HTTP-маршрут страницы настроек и переключателей.
 *
 * Зачем маршрут, а не Remote: странице нужны данные проекта с диска (план,
 * блокеры, расхождения), а Remote-сервис требует регистрации в BFF и
 * генерации клиентских типов. Один именованный маршрут решает ту же задачу
 * без этого слоя.
 *
 * Безопасность: маршрут отвечает только `GET` (данные) и `POST` (переключение
 * одного флага). Он не пишет произвольные файлы и не выполняет команды —
 * намеренно узкая поверхность, чтобы страница не стала способом обойти guards.
 */

import { readFileSync, existsSync } from 'node:fs'

import { snapshot } from './dashboard.mjs'
import {
  effectiveGuards,
  readLive,
  toggleGuard,
  toggleLocalFirst,
  togglePending,
  writeLive,
} from './live.mjs'

/** Префикс маршрутов плагина. */
export const API_PREFIX = '/era/api'

/** Коды ответа. */
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }

/** Ответ JSON. */
function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS })
}

/**
 * Читает журнал отказов.
 *
 * Журнал пишет guard-механизм; страница читает файл, а не память, иначе
 * после перезапуска журнал выглядел бы пустым, хотя отказы были.
 */
export function readDenialJournal(path, limit = 200) {
  if (typeof path !== 'string' || path === '' || !existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(parsed)) return []
    return parsed.slice(-limit)
  } catch {
    return []
  }
}

/**
 * Что зарегистрировано в плагине — для вкладки «Возможности».
 *
 * `registered` приходит снаружи: только host-часть знает, что реально
 * смонтировано. Страница не должна угадывать по конфигурации: конфигурация
 * может обещать то, что не поднялось.
 */
export function describeRegistered(registered) {
  const tools = {}
  for (const name of registered?.tools ?? []) {
    tools[name] = { kind: 'tools', title: name, enabled: true }
  }
  const skills = {}
  for (const name of registered?.skills ?? []) {
    skills[name] = { kind: 'skills', title: name, enabled: true }
  }
  return {
    tools,
    skills,
    plugins: (registered?.plugins ?? []).map((item) => ({
      name: item.name,
      enabled: item.enabled !== false,
      note: item.note ?? '',
    })),
  }
}

/**
 * Обработчик маршрута.
 *
 * @param options `{ cwd, cfg, stateDir, registered, denialPath, live }`
 *   `cwd` — каталог сессии; `registered` — что смонтировано.
 */
export function makeHandler(options) {
  const livePath = options.livePath
  const denialPath = options.denialPath

  // `cfg` — функция, а не объект: конфигурацию нельзя зафиксировать при
  // регистрации маршрута, иначе смена настроек профиля не была бы видна.
  const ctxFor = () => ({ cwd: options.cwd(), cfg: options.cfg() })

  return async (request) => {
    const url = new URL(request.url, 'http://localhost')
    const method = request.method.toUpperCase()

    if (method !== 'GET' && method !== 'POST') {
      return new Response('Метод не поддерживается', {
        status: 405,
        headers: { allow: 'GET, POST' },
      })
    }

    // GET /era/api — снимок всех вкладок.
    if (method === 'GET' && (url.pathname === API_PREFIX || url.pathname === `${API_PREFIX}/`)) {
      const live = readLive(livePath)
      const data = await snapshot(ctxFor(), {
        live,
        known: describeRegistered(options.registered()),
        journal: readDenialJournal(denialPath),
        rulesText: options.rulesText ? options.rulesText() : '',
      })
      return json({ ok: true, data })
    }

    // POST /era/api/toggle — переключить один флаг.
    if (method === 'POST' && url.pathname === `${API_PREFIX}/toggle`) {
      let body
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, error: 'тело запроса не разобрано как JSON' }, 400)
      }

      const key = typeof body?.key === 'string' ? body.key : ''
      const value = body?.value
      const live = readLive(livePath)

      if (key === 'localFirst') {
        const result = toggleLocalFirst(live, value)
        if (!result.ok) return json({ ok: false, error: result.reason }, 400)
        writeLive(livePath, result.live)
        return json({ ok: true, key, value, live: true, guards: effectiveGuards(options.cfg(), result.live) })
      }

      // Отложенное переключение модуля: `module:prompt`, `module:godot` и т. д.
      if (key.startsWith('module:')) {
        const scope = key.slice('module:'.length)
        const result = togglePending(live, scope, value)
        if (!result.ok) return json({ ok: false, error: result.reason }, 400)
        writeLive(livePath, result.live)
        return json({ ok: true, key, value, live: false })
      }

      const result = toggleGuard(live, key, value)
      if (!result.ok) return json({ ok: false, error: result.reason }, 400)
      writeLive(livePath, result.live)
      return json({ ok: true, key, value, live: true, guards: effectiveGuards(options.cfg(), result.live) })
    }

    // POST /era/api/reset — вернуть всё к конфигурации профиля.
    if (method === 'POST' && url.pathname === `${API_PREFIX}/reset`) {
      writeLive(livePath, { guards: {}, models: {}, updated: '' })
      return json({ ok: true, guards: effectiveGuards(options.cfg(), { guards: {} }) })
    }

    return json({ ok: false, error: `неизвестный маршрут: ${url.pathname}` }, 404)
  }
}

/** Регистрирует маршрут через сервис веб-сервера. */
export function registerRoute(scoped, options, log) {
  const webServer = scoped.webServer
  if (webServer === undefined || webServer === null) {
    log.info('веб-сервер недоступен: страница настроек не зарегистрирована')
    return null
  }
  if (typeof webServer.register !== 'function') {
    log.warn('у сервиса webServer нет register: страница настроек не зарегистрирована')
    return null
  }

  const handler = makeHandler(options)
  const dispose = webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    resource: (request) => handler(request),
  })
  log.info(`страница настроек: маршрут ${API_PREFIX}`)
  return dispose
}
