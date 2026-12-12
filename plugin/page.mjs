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
export const API_PREFIX = '/gds/api'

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

  // Проверяем на месте регистрации, а не на каждом запросе. Если передать
  // объект вместо функции, ошибка всплывала бы только при открытии страницы
  // — и выглядела бы как «HTTP 400» без объяснения. Такое уже случилось.
  if (typeof options.cwd !== 'function') {
    throw new TypeError('page: options.cwd должен быть функцией (каталог сессии известен только во время работы)')
  }
  if (typeof options.cfg !== 'function') {
    throw new TypeError('page: options.cfg должен быть функцией, возвращающей конфигурацию')
  }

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

    // GET /gds/api — снимок всех вкладок.
    if (method === 'GET' && (url.pathname === API_PREFIX || url.pathname === `${API_PREFIX}/`)) {
      const live = readLive(livePath)
      const data = await snapshot(ctxFor(), {
        live,
        known: describeRegistered(options.registered()),
        journal: readDenialJournal(denialPath),
        rulesText: options.rulesText ? options.rulesText() : '',
        presets: options.presets ? await options.presets() : [],
      })
      return json({ ok: true, data })
    }

    // POST /gds/api/toggle — переключить один флаг.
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

    // POST /gds/api/reset — вернуть всё к конфигурации профиля.
    if (method === 'POST' && url.pathname === `${API_PREFIX}/reset`) {
      writeLive(livePath, { guards: {}, models: {}, updated: '' })
      return json({ ok: true, guards: effectiveGuards(options.cfg(), { guards: {} }) })
    }

    return json({ ok: false, error: `неизвестный маршрут: ${url.pathname}` }, 404)
  }
}

/**
 * Превращает обработчик в узле-обработчик HTTP.
 *
 * Почему не `resource`: маршрут-ресурс отвечает только на `GET` и `HEAD`, а
 * любой другой метод получает 405 ещё до вызова обработчика. Переключение
 * тумблера — это `POST`, и через `resource` он не дошёл бы никогда.
 * Обработчик получает все методы и решает сам.
 */
export function nodeHandler(handler) {
  return async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks)

      const url = `http://localhost${req.url ?? '/'}`
      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers)) {
        for (const item of typeof value === 'string' ? [value] : (value ?? [])) headers.append(name, item)
      }

      const request = new Request(url, {
        method: req.method ?? 'GET',
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      })

      const response = await handler(request)
      const text = await response.text()
      const out = new Headers()
      for (const [name, value] of response.headers) out.set(name, value)
      res.writeHead(response.status, Object.fromEntries(out))
      res.end(text)
    } catch (error) {
      // Ответ 400 без тела выглядел бы как «сломанная страница». Пишем
      // причину: при отладке это единственный след.
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`ошибка страницы настроек: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * Политика доступа к маршруту: чтение открыто, запись требует сессии.
 *
 * РАЗБОР ПОСЛЕ ОБНОВЛЕНИЯ DSH. В DSH 0.3 появился слой авторизации
 * маршрутов: маршрут без поля `auth` требует сессию. Порядок проверки
 * (`dsh-client-connection`):
 *
 *   1. Host и Origin сверяются с доверенными (`isTrustedApiRequest`):
 *      запрос с чужого сайта получает 403 ещё до всякой сессии — это
 *      защита от «страница на другом сайте дёргает ваш localhost»;
 *   2. затем вызывается `connection.authentication.authenticate()`;
 *   3. `dsh-host-authentication-desktop` ищет cookie `dsh-desktop-session`
 *      и сравнивает её с ожидаемым значением.
 *
 * ПОЧЕМУ ЧТЕНИЕ ОТКРЫТО. Две причины.
 *
 *   • Плагин публичный. Проверка сессии есть не в каждом составе DSH: в
 *     web-профиле и в sdk-пресете плагина авторизации может не быть. Тогда
 *     `authenticate()` вернёт пусто, и маршрут с политикой `required`
 *     ответит 503 — страница не откроется вовсе, хотя данные безобидны.
 *   • Читаются те же сведения, что лежат в файлах проекта: этап, план,
 *     блокеры, список правил. Локальный процесс и так может их прочитать.
 *
 * ПОЧЕМУ ЗАПИСЬ ЗАКРЫТА. Переключение флага меняет поведение агента:
 * выключить запрет, направить запросы на другую модель. Это действие, а не
 * просмотр; оно требует подтверждённой сессии.
 *
 * ЧТО ЭТО НЕ ОТКРЫВАЕТ. Забор Host/Origin остаётся в силе для обоих
 * случаев: запрос с чужого Origin получает 403 независимо от политики.
 * Открытым остаётся локальный доступ — то есть тот, у кого уже есть доступ
 * к машине.
 *
 * @param request входящий запрос
 * @returns `anonymous` для чтения, `required` для изменения
 */
export function routeAuth(request) {
  const method = typeof request?.method === 'string' ? request.method.toUpperCase() : ''
  if (method === 'GET' || method === 'HEAD') return 'anonymous'
  return 'required'
}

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
    // Чтение открыто, изменение требует сессии — см. `routeAuth`.
    auth: routeAuth,
    handler: nodeHandler(handler),
  })
  log.info(`страница настроек: маршрут ${API_PREFIX}`)
  return dispose
}
