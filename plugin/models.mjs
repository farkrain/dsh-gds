/**
 * Модели: три роли, маршрутизация задач, локальный сервер (ТЗ §12.2–12.4).
 *
 * Три роли, а не три модели:
 *
 *   director  облачная      курс, постановка, приёмка, вопросы человеку
 *   executor  локальная     код, тесты, документы по готовой карточке
 *   reviewer  та же, что исполнитель (`reviewer: same`)
 *
 * Маршрутизация (ТЗ §12.3):
 *   1. по умолчанию — локальная: она быстрее и не тратит баланс;
 *   2. локальной нужны чёткие карточки — иначе облако;
 *   3. сервер не поднят → поднять, **видимо**: пользователь должен видеть,
 *      что 60–100 секунд уходят на загрузку модели, а не на «зависание»;
 *   4. не влезает в окно и не делится → облако;
 *   5. остановка сервера перед сборками и в конце сессии — автоматически.
 *
 * Расхождение с ТЗ: §12.3 говорит «поднять bat-файлом». На этой машине
 * запуск — PowerShell-скрипт `strata-model.ps1` с действиями iq3-64k |
 * iq4-64k | iq3-256k | stop | status. Поэтому путь и действие вынесены в
 * конфигурацию, а не зашиты: у другой машины будет другое.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

/** Роли. Порядок важен для отчёта. */
export const ROLES = ['director', 'executor', 'reviewer']

/** Названия ролей по-русски. */
export const ROLE_TITLES = {
  director: 'директор',
  executor: 'исполнитель',
  reviewer: 'ревьюер',
}

/** Провайдеры, считающиеся локальными: не тратят баланс. */
export const LOCAL_PROVIDERS = ['strata', 'strata-iq3', 'ollama', 'orcestr', 'unslot']

/** Обязательные поля карточки задачи для локальной модели (ТЗ §12.3 п.2). */
export const CARD_FIELDS = ['title', 'where', 'done', 'excluded']

/** Поля карточки по-русски — для сообщения о нехватке. */
const CARD_TITLES = {
  title: 'что сделать',
  where: 'где (файлы или каталоги)',
  done: 'готово когда (проверяемый признак)',
  excluded: 'не входит (что специально не трогаем)',
}

/**
 * Разбирает ссылку на модель вида `провайдер/модель`.
 *
 * Имя модели может содержать слэш (`z-ai/glm-5.2`), поэтому делим по
 * первому слэшу, а не по последнему.
 */
export function parseModelRef(ref) {
  const text = String(ref ?? '').trim()
  if (text === '') return null
  const index = text.indexOf('/')
  if (index === -1) return { provider: '', model: text }
  return { provider: text.slice(0, index), model: text.slice(index + 1) }
}

/** Собирает ссылку обратно. */
export function formatModelRef(provider, model) {
  if (provider === '') return model
  return `${provider}/${model}`
}

/**
 * Разрешает три роли в конкретные модели.
 *
 * `reviewer: same` означает «как исполнитель» (ТЗ §12.2). Это не лень, а
 * смысл: ревьюер должен быть не слабее исполнителя, иначе проверка ничего
 * не ловит, а сильнее — незачем для проверки по чек-листу.
 */
export function resolveRoles(models) {
  const director = parseModelRef(models?.director)
  const executor = parseModelRef(models?.executor)
  const reviewerRaw = String(models?.reviewer ?? 'same').trim()

  let reviewer
  if (reviewerRaw === '' || reviewerRaw === 'same') {
    reviewer = executor
  } else {
    reviewer = parseModelRef(reviewerRaw)
  }

  return {
    director: { role: 'director', ref: director, ...(director ?? {}) },
    executor: { role: 'executor', ref: executor, ...(executor ?? {}) },
    reviewer: { role: 'reviewer', ref: reviewer, ...(reviewer ?? {}) },
    sameReviewer: reviewerRaw === '' || reviewerRaw === 'same',
  }
}

/** Локальная ли модель. */
export function isLocal(provider) {
  return LOCAL_PROVIDERS.includes(String(provider ?? '').toLowerCase())
}

/**
 * Готова ли карточка для локальной модели.
 *
 * Возвращает список недостающих полей. Пустой список — карточка полная.
 * Проверка нарочно простая: не «хорошая ли карточка», а «есть ли в ней
 * всё, без чего локальная модель начнёт додумывать».
 */
export function cardMissing(card) {
  const missing = []
  for (const field of CARD_FIELDS) {
    const value = card?.[field]
    if (typeof value !== 'string' || value.trim() === '') missing.push(field)
  }
  return missing
}

/**
 * Решает, куда идёт задача.
 *
 * Возвращает `{ role, provider, model, local, reason }`.
 * Решение всегда объясняется: «почему на облако» — самый частый вопрос,
 * и без причины маршрутизация выглядит произволом.
 */
export function routeTask(task, cfg) {
  const models = cfg?.models ?? {}
  const roles = resolveRoles(models)
  const card = task?.card ?? {}
  const missing = cardMissing(card)

  const toDirector = (reason) => ({
    role: 'director',
    provider: roles.director.provider,
    model: roles.director.model,
    local: isLocal(roles.director.provider),
    reason,
  })

  const toExecutor = (reason) => ({
    role: 'executor',
    provider: roles.executor.provider,
    model: roles.executor.model,
    local: isLocal(roles.executor.provider),
    reason,
  })

  // 1. Карточка не готова — локальная начнёт додумывать.
  if (missing.length > 0) {
    const names = missing.map((field) => CARD_TITLES[field] ?? field).join('; ')
    return toDirector(`карточка не готова, нет: ${names}`)
  }

  // 2. Локальная не первая по настройке — значит облако по решению владельца.
  if (models.localFirst === false) {
    return toDirector('localFirst выключен в конфигурации')
  }

  // 3. Не влезает в окно локальной и не делится — облако.
  const localContext = Number(models.localContext ?? 0)
  const estimate = Number(task?.estimatedTokens ?? 0)
  if (localContext > 0 && estimate > 0 && estimate > localContext && task?.splittable !== true) {
    return toDirector(`не влезает в окно локальной (${estimate} > ${localContext}) и не делится`)
  }

  return toExecutor('карточка полная, локальная первая по настройке')
}

/**
 * Проверяет, отвечает ли локальный сервер.
 *
 * Стучится в `/health` — тот же адрес, которым пользуется скрипт запуска.
 * Возвращает `{ up, model, context, error }`; на любой сбой `up: false`,
 * а не исключение: «сервер лежит» — обычная ситуация, а не авария.
 */
export async function serverStatus(baseUrl, timeoutMs = 3000) {
  const url = `${String(baseUrl ?? '').replace(/\/+$/, '')}/health`
  if (String(baseUrl ?? '') === '') {
    return { up: false, model: '', context: 0, error: 'адрес сервера не задан' }
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const response = await fetch(url, { signal: controller.signal })
    clearTimeout(timer)
    if (!response.ok) {
      return { up: false, model: '', context: 0, error: `HTTP ${response.status}` }
    }
    const data = await response.json()
    return {
      up: true,
      model: typeof data?.model === 'string' ? data.model : '',
      context: typeof data?.max_context === 'number' ? data.max_context : 0,
      error: '',
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { up: false, model: '', context: 0, error: message }
  }
}

/**
 * Запускает действие скрипта сервера.
 *
 * `видимо` (ТЗ §12.3 п.3) означает: пользователь должен видеть, что идёт
 * загрузка модели, а не что агент завис. Поэтому вывод собирается и
 * возвращается целиком, а не глотается.
 *
 * Оболочка: на этой машине `pwsh` (PowerShell 7) не установлен, есть только
 * `powershell.exe` (5.1). Поэтому пробуем `pwsh` и при его отсутствии
 * повторяем через `powershell`. Проверять наличие заранее пробным запуском
 * дороже, чем один раз поймать ENOENT.
 *
 * Возвращает `{ ok, code, output, timedOut, shell }`.
 */
export function runServerScript(scriptPath, action, timeoutMs = 300000) {
  return runWithShell('pwsh', scriptPath, action, timeoutMs).then((first) => {
    if (first.shellMissing !== true) return first
    return runWithShell('powershell', scriptPath, action, timeoutMs)
  })
}

/** Один запуск конкретной оболочкой. */
function runWithShell(shell, scriptPath, action, timeoutMs) {
  return new Promise((resolveRun) => {
    if (typeof scriptPath !== 'string' || scriptPath === '' || !existsSync(scriptPath)) {
      resolveRun({
        ok: false,
        code: null,
        output: `Скрипт сервера не найден: ${scriptPath === '' ? 'путь не задан' : scriptPath}`,
        timedOut: false,
        shell,
      })
      return
    }

    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-Action',
      action,
    ]

    let child
    try {
      child = spawn(shell, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolveRun({
        ok: false,
        code: null,
        output: `Оболочка ${shell} не запущена: ${error instanceof Error ? error.message : String(error)}`,
        timedOut: false,
        shellMissing: true,
        shell,
      })
      return
    }

    let output = ''
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        /* процесс уже завершился */
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      const missing = error.code === 'ENOENT'
      resolveRun({
        ok: false,
        code: null,
        output: missing ? `Оболочка ${shell} не найдена.` : `${output}\n${error.message}`,
        timedOut,
        shellMissing: missing,
        shell,
      })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ ok: code === 0 && !timedOut, code, output: output.trim(), timedOut, shell })
    })
  })
}

/**
 * Пакетный файл ли это (`.cmd`, `.bat`).
 *
 * Отличать нужно потому, что пакетный файл запускают иначе: у него нет
 * параметра `-Action`, и он часто открывает своё окно — например, монитор
 * работы модели. Запускать его надо отдельно от DSH, иначе монитор
 * окажется внутри процесса плагина и человек его не увидит.
 */
export function isBatchScript(path) {
  return /\.(cmd|bat)$/i.test(String(path ?? ''))
}

/**
 * Запускает пакетный файл в отдельном окне и не ждёт его завершения.
 *
 * ЗАЧЕМ ОТДЕЛЬНОЕ ОКНО. Скрипт запуска страты держит монитор открытым,
 * пока человек его не закроет, и заканчивается `pause`. Если ждать его
 * завершения, плагин будет ждать вечно, хотя модель уже работает. Поэтому
 * процесс отвязан: окно живёт своей жизнью, а готовность проверяется по
 * `/health`.
 *
 * @param scriptPath путь к `.cmd` или `.bat`
 * @returns `{ ok, output }` — запущен ли процесс, без ожидания
 */
export function launchDetached(scriptPath) {
  return new Promise((resolveLaunch) => {
    if (typeof scriptPath !== 'string' || scriptPath === '' || !existsSync(scriptPath)) {
      resolveLaunch({
        ok: false,
        output: `Скрипт запуска не найден: ${scriptPath === '' ? 'путь не задан' : scriptPath}`,
      })
      return
    }
    let child
    try {
      // `start` открывает окно и сразу отдаёт управление. Пустая пара
      // кавычек — заголовок окна: без неё `start` съедает путь как заголовок.
      child = spawn('cmd', ['/c', 'start', '""', scriptPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
    } catch (error) {
      resolveLaunch({ ok: false, output: `Запуск не удался: ${error instanceof Error ? error.message : String(error)}` })
      return
    }
    child.on('error', (error) => {
      resolveLaunch({ ok: false, output: `Запуск не удался: ${error.message}` })
    })
    child.on('spawn', () => {
      try {
        child.unref()
      } catch {
        /* отвязка не удалась — процесс всё равно уже идёт */
      }
      resolveLaunch({ ok: true, output: `Открыто окно: ${scriptPath}` })
    })
  })
}

/**
 * Ждёт, пока сервер начнёт отвечать.
 *
 * Модель на 35 миллиардов параметров загружается минуты, и один запрос
 * `serverStatus` сразу после запуска всегда показывает «не отвечает».
 * Поэтому ждём циклом, пока не ответит или не выйдет время.
 *
 * @param baseUrl адрес сервера
 * @param timeoutMs сколько ждать всего
 * @param onTick вызывается при каждой проверке — чтобы писать в лог
 * @returns последний `serverStatus`
 */
export async function waitForServer(baseUrl, timeoutMs = 300000, onTick) {
  const started = Date.now()
  let last = await serverStatus(baseUrl, 5000)
  let attempt = 0
  while (!last.up && Date.now() - started < timeoutMs) {
    attempt += 1
    if (typeof onTick === 'function') {
      try {
        onTick(attempt, Math.round((Date.now() - started) / 1000))
      } catch {
        /* наблюдение не мешает ожиданию */
      }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 3000))
    last = await serverStatus(baseUrl, 5000)
  }
  return last
}

/**
 * Возвращает `{ ready, started, output, reason }`. Если поднимать запрещено
 * конфигурацией — говорит об этом прямо, а не молча уходит на облако:
 * молчаливая подмена локальной облачной запрещена правилами проекта.
 */
export async function ensureServer(cfg) {
  const models = cfg?.models ?? {}
  const baseUrl = String(models.localBaseUrl ?? '')
  const status = await serverStatus(baseUrl)

  if (status.up) {
    return { ready: true, started: false, output: '', reason: `сервер отвечает: ${status.model || 'модель не названа'}` }
  }

  if (models.autoStartServer === false) {
    return {
      ready: false,
      started: false,
      output: '',
      reason: `сервер не отвечает (${status.error}), автозапуск выключен`,
    }
  }

  const script = String(models.serverScript ?? '')
  const action = String(models.serverAction ?? 'iq3-64k')

  // Пакетный файл запускает модель сам и держит окно монитора открытым.
  // Ждать его завершения бессмысленно: оно наступит, когда человек закроет
  // монитор. Поэтому запускаем отвязанно и ждём готовности по `/health`.
  if (isBatchScript(script)) {
    const launched = await launchDetached(script)
    if (!launched.ok) {
      return { ready: false, started: false, output: launched.output, reason: launched.output }
    }
    const after = await waitForServer(baseUrl, Number(models.startTimeoutMs ?? 360000))
    return {
      ready: after.up,
      started: true,
      output: launched.output,
      reason: after.up
        ? `сервер поднят: ${after.model || 'модель не названа'}`
        : `окно запуска открыто, но сервер не ответил за отведённое время (${after.error})`,
    }
  }

  const run = await runServerScript(script, action)

  if (!run.ok) {
    return {
      ready: false,
      started: false,
      output: run.output,
      reason: run.timedOut
        ? `запуск сервера не уложился во время (${action})`
        : `запуск сервера не удался (код ${run.code ?? '—'}, действие ${action})`,
    }
  }

  // После успешного запуска проверяем ещё раз: скрипт мог отчитаться, а
  // сервер — не подняться. Доверять коду возврата тут мало.
  const after = await waitForServer(baseUrl, Number(models.startTimeoutMs ?? 360000))
  return {
    ready: after.up,
    started: true,
    output: run.output,
    reason: after.up
      ? `сервер поднят: ${after.model || 'модель не названа'}`
      : `скрипт отработал, но сервер не отвечает (${after.error})`,
  }
}

/**
 * Останавливает сервер и проверяет, что он действительно остановился.
 *
 * Проверка обязательна: код возврата скрипта не значит «остановлено».
 * Живой прогон это подтвердил — `strata-model.ps1 -Action stop` вернул 0,
 * напечатал `stopped`, а сервер остался работать: внутри скрипта проверка
 * ищет слова `serving|running`, тогда как `strata launch --status` отвечает
 * `ready at http://…`. Поэтому доверять коду возврата нельзя, и результат
 * проверяется по-настоящему.
 *
 * Возвращает `{ ok, output, stillUp, reason }`.
 */
export async function stopServer(cfg) {
  const models = cfg?.models ?? {}
  // Остановка может жить в отдельном файле: запуск — пакетный файл с окном
  // монитора, а остановка — скрипт с параметром действия. Пустое поле
  // означает «как раньше»: берём скрипт запуска.
  const script = String(models.stopScript ?? '') || String(models.serverScript ?? '')
  const action = String(models.stopAction ?? 'stop')
  const baseUrl = String(models.localBaseUrl ?? '')
  const run = await runServerScript(script, action, 180000)

  const after = await serverStatus(baseUrl, 5000)
  if (!after.up) {
    return { ok: true, output: run.output, stillUp: false, reason: 'сервер остановлен' }
  }

  return {
    ok: false,
    output: run.output,
    stillUp: true,
    reason:
      `скрипт отчитался (код ${run.code ?? '—'}), но сервер всё ещё отвечает: ${after.model || 'модель не названа'}. ` +
      'Проверьте действие остановки в скрипте сервера.',
  }
}

/**
 * Нужно ли остановить сервер перед сборкой.
 * ТЗ §12.3 п.5: остановка перед сборками автоматическая.
 */
export function shouldStopBeforeBuild(cfg, action) {
  if (cfg?.models?.stopBeforeBuild !== true) return false
  return action === 'build' || action === 'export'
}

/** Человеческая сводка по ролям: кто на какой модели. */
export function describeRoles(cfg) {
  const roles = resolveRoles(cfg?.models)
  const lines = []
  for (const role of ROLES) {
    const item = roles[role]
    const title = ROLE_TITLES[role]
    if (item.ref === null) {
      lines.push(`  ${title}: не настроена`)
      continue
    }
    const where = isLocal(item.provider) ? 'локальная' : 'облачная'
    const note = role === 'reviewer' && roles.sameReviewer ? ' (как исполнитель)' : ''
    // ref — объект { provider, model }; печатать его напрямую нельзя,
    // иначе в ответе появляется «[object Object]» вместо названия модели.
    const name = formatModelRef(item.provider, item.model)
    lines.push(`  ${title}: ${name} — ${where}${note}`)
  }
  return lines.join('\n')
}
