/**
 * Разбор скриншота локальной vision-моделью — без облачных токенов.
 *
 * ЗАЧЕМ СКРИПТ, А НЕ ОДНА ИНСТРУКЦИЯ В СКИЛЛЕ. Разбор — сетевой запрос с
 * картинкой в base64. Если модель делает это вручную через `pwsh`, ошибка
 * кодировки не видна: на русской Windows PowerShell собирает тело запроса в
 * cp1251, до модели доезжают вопросительные знаки вместо подписей, и разбор
 * «проходит успешно», не прочитав ни одной надписи на экране. Это уже
 * случалось: в прежнем скилле стояло отдельное предупреждение про UTF-8.
 * Скрипт отправляет байты сам, и такой ошибки не бывает.
 *
 * Запуск:
 *   node tools/era-vision.mjs --image <файл.png> [--model qwen2.5vl:3b]
 *                             [--url http://127.0.0.1:11434] [--json]
 *
 * Модель по умолчанию — из конфигурации плагина (`vision.model`), затем
 * `qwen2.5vl:3b`. Имя из Ollama: тег отделяется двоеточием, а не дефисом.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

import { normalizeConfig } from '../plugin/config.mjs'

/** Вопрос по умолчанию: три вещи, которые видно на любом экране игры. */
export const DEFAULT_PROMPT = [
  'Это экран игры. Перечисли по пунктам:',
  '1) какие элементы интерфейса видны;',
  '2) все текстовые подписи дословно, как они написаны;',
  '3) есть ли обрезанные, наложенные друг на друга или пустые блоки.',
].join('\n')

/** Предел размера картинки: больший файл модель всё равно не прочитает. */
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024

function parseArgs(argv) {
  const out = { image: '', model: '', url: '', prompt: '', json: false, timeout: 120000 }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1] ?? ''
      i += 1
      return value
    }
    if (arg === '--image' || arg === '-Image') {
      out.image = next()
      continue
    }
    if (arg.startsWith('--image=')) {
      out.image = arg.slice('--image='.length)
      continue
    }
    if (arg === '--model' || arg === '-Model') {
      out.model = next()
      continue
    }
    if (arg.startsWith('--model=')) {
      out.model = arg.slice('--model='.length)
      continue
    }
    if (arg === '--url' || arg === '-Url') {
      out.url = next()
      continue
    }
    if (arg.startsWith('--url=')) {
      out.url = arg.slice('--url='.length)
      continue
    }
    if (arg === '--prompt' || arg === '-Prompt') {
      out.prompt = next()
      continue
    }
    if (arg.startsWith('--prompt=')) {
      out.prompt = arg.slice('--prompt='.length)
      continue
    }
    if (arg === '--timeout') {
      out.timeout = Number(next()) || 120000
      continue
    }
    if (arg === '--json' || arg === '-Json') out.json = true
  }
  return out
}

/**
 * Отправляет картинку модели и возвращает её ответ.
 *
 * Тело собирается объектом и сериализуется в UTF-8 байты явно: именно здесь
 * ломалась кириллица в PowerShell-версии.
 *
 * @returns `{ ok, text, reason }` — ошибка возвращается, а не бросается
 */
export async function describeImage(options = {}) {
  const imagePath = String(options.image ?? '')
  if (imagePath === '') return { ok: false, text: '', reason: 'не указан файл изображения' }
  if (!existsSync(imagePath)) return { ok: false, text: '', reason: `файл не найден: ${imagePath}` }

  let size = 0
  try {
    size = statSync(imagePath).size
  } catch (error) {
    return { ok: false, text: '', reason: `файл не прочитан: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (size === 0) return { ok: false, text: '', reason: 'файл пуст' }
  if (size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      text: '',
      reason: `файл ${Math.round(size / 1024 / 1024)} МБ — больше предела ${MAX_IMAGE_BYTES / 1024 / 1024} МБ`,
    }
  }

  let base64 = ''
  try {
    base64 = readFileSync(imagePath).toString('base64')
  } catch (error) {
    return { ok: false, text: '', reason: `файл не прочитан: ${error instanceof Error ? error.message : String(error)}` }
  }

  const url = `${String(options.url ?? 'http://127.0.0.1:11434').replace(/\/+$/, '')}/api/generate`
  const model = String(options.model ?? 'qwen2.5vl:3b')
  const prompt = String(options.prompt ?? DEFAULT_PROMPT)

  const body = JSON.stringify({
    model,
    prompt,
    images: [base64],
    stream: false,
    options: { temperature: 0.1 },
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeout ?? 120000)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body,
      signal: controller.signal,
    })
    clearTimeout(timer)

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      return {
        ok: false,
        text: '',
        reason: `модель ответила HTTP ${response.status}${detail === '' ? '' : `: ${detail.slice(0, 200)}`}`,
      }
    }

    const data = await response.json()
    const text = typeof data?.response === 'string' ? data.response.trim() : ''
    if (text === '') return { ok: false, text: '', reason: 'модель вернула пустой ответ' }
    return { ok: true, text, reason: '' }
  } catch (error) {
    clearTimeout(timer)
    const message = error instanceof Error ? error.message : String(error)
    const hint = /abort/i.test(message)
      ? ' — модель не ответила за отведённое время'
      : /fetch failed|ECONNREFUSED/i.test(message)
        ? ' — Ollama не отвечает; запустите её или укажите --url'
        : ''
    return { ok: false, text: '', reason: `${message}${hint}` }
  }
}

/** Имя модели по умолчанию: из конфигурации плагина, иначе из Ollama. */
export function defaultModel(config) {
  const cfg = config ?? normalizeConfig({})
  const configured = cfg?.vision?.model
  return typeof configured === 'string' && configured !== '' ? configured : 'qwen2.5vl:3b'
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.image === '') {
    console.error('Не указан файл: node tools/era-vision.mjs --image <файл.png> [--model ...]')
    return 2
  }

  const model = args.model === '' ? defaultModel() : args.model
  const result = await describeImage({
    image: resolve(args.image),
    model,
    url: args.url === '' ? 'http://127.0.0.1:11434' : args.url,
    prompt: args.prompt === '' ? DEFAULT_PROMPT : args.prompt,
    timeout: args.timeout,
  })

  if (args.json) {
    console.log(JSON.stringify({ ok: result.ok, model, text: result.text, reason: result.reason }, null, 2))
    return result.ok ? 0 : 1
  }

  if (!result.ok) {
    console.error(`Разбор не выполнен: ${result.reason}`)
    return 1
  }

  console.log(`Модель: ${model}`)
  console.log('')
  console.log(result.text)
  return 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  process.exitCode = await main()
}
