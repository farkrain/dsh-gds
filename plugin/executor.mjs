/**
 * Исполнитель: проверка и запуск локальной модели.
 *
 * ЗАЧЕМ ОТДЕЛЬНЫЙ ИНСТРУМЕНТ. Правило проекта: облачная модель — директор,
 * локальная — исполнитель. Агент его нарушал молча: локальный сервер лежал,
 * обращаться было некуда, и задача незаметно уходила облачной модели. Слова
 * «недоступна — скажи об этом» не помогали, потому что никто не проверял.
 *
 * Теперь проверка — действие, а не просьба. Инструмент `executor_ready`
 * смотрит `/health` и, если сервер молчит, запускает его тем же скриптом,
 * которым пользуется команда `/models start`. Возвращает готовность или
 * точную причину отказа. Молча подменить исполнителя облачной моделью больше
 * нельзя: это видно в логе и в ответе инструмента.
 *
 * ПОЧЕМУ НЕ АВТОЗАПУСК ПРИ СТАРТЕ. Модель занимает гигабайты и минуты
 * загрузки. Держать её в памяти с момента запуска DSH — значит платить
 * временем за каждую сессию, даже когда правок кода не будет. Поэтому
 * запуск — по требованию: когда задача действительно идёт к исполнителю.
 */

import { ensureServer, resolveRoles, serverStatus } from './models.mjs'

/** Текстовый вывод инструмента: та же форма, что у Godot-инструментов. */
function textOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : String(value) }],
  }
}

/** Строка о готовности: модель, адрес, контекст. */
function describeReady(status, executor) {
  const lines = ['Исполнитель готов.']
  if (executor !== null) lines.push(`Модель: ${executor.provider}/${executor.model}`)
  if (typeof status?.model === 'string' && status.model !== '') lines.push(`Сервер называет: ${status.model}`)
  if (typeof status?.context === 'number' && status.context > 0) lines.push(`Окно контекста: ${status.context}`)
  lines.push('Передайте задачу через subagent, указав provider и model исполнителя.')
  return lines.join('\n')
}

/**
 * Готова ли локальная модель; запускает, если не отвечает.
 *
 * @param cfg нормализованная конфигурация
 * @returns `{ ready, reason, executor, started }`
 */
export async function ensureExecutor(cfg) {
  const roles = resolveRoles(cfg?.models ?? {})
  const executor = roles.executor?.ref ?? null
  const baseUrl = String(cfg?.models?.localBaseUrl ?? '')

  if (baseUrl === '') {
    return {
      ready: false,
      reason:
        'Адрес локальной модели не задан: models.localBaseUrl в конфигурации плагина. ' +
        'Без адреса проверить и запустить исполнителя нельзя.',
      executor,
      started: false,
    }
  }

  const before = await serverStatus(baseUrl)
  if (before.up) {
    return { ready: true, reason: describeReady(before, executor), executor, started: false }
  }

  // Сервер не отвечает. Запускаем тем же скриптом, что и `/models start`:
  // `ensureServer` уважает `autoStartServer` и ничего не запускает, если
  // автозапуск выключен человеком.
  const ensured = await ensureServer(cfg)
  if (ensured.ready) {
    const after = await serverStatus(baseUrl, 10000)
    return { ready: true, reason: describeReady(after, executor), executor, started: true }
  }

  const output = typeof ensured.output === 'string' ? ensured.output.trim() : ''
  return {
    ready: false,
    reason:
      `Локальная модель не поднялась. ${ensured.reason}` +
      (output === '' ? '' : ` Вывод скрипта: ${output.slice(0, 500)}`) +
      '\nНе подменяйте исполнителя облачной моделью молча: скажите человеку, что код некому править.',
    executor,
    started: true,
  }
}

/**
 * Регистрирует инструмент.
 *
 * @param scoped контекст с сервисом tools
 * @param cfg нормализованная конфигурация
 * @param log логгер
 */
export function registerExecutorTool(scoped, cfg, log) {
  scoped.tools.register({
    name: 'executor_ready',
    description:
      'Проверить локальную модель-исполнителя и запустить её, если она не отвечает. ' +
      'Вызывать перед передачей задачи на код через subagent. ' +
      'Возвращает готовность или точную причину отказа.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: textOutput(),
    timeoutMs: 330000,
    async execute() {
      try {
        const result = await ensureExecutor(cfg)
        if (result.ready) {
          log.info(`исполнитель готов${result.started ? ' (запущен сейчас)' : ''}`)
          return result.reason
        }
        log.warn(`исполнитель не готов: ${result.reason.slice(0, 200)}`)
        return result.reason
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn(`проверка исполнителя сорвалась: ${message}`)
        return `Проверка исполнителя сорвалась: ${message}`
      }
    },
  })
}
