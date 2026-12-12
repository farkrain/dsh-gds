/**
 * Аудит понятности пользовательских текстов.
 *
 * ЧТО СЧИТАЕТСЯ. Понятность проверяется не «на глаз», а тремя числами,
 * которые можно сравнить до и после правки:
 *
 *   1. Длина предложения. Человек держит в голове ~15–20 слов. Предложение
 *      на 40 слов читают дважды и всё равно теряют смысл.
 *   2. Жаргон. Слово, которого нет в обычной речи, но есть в нашей работе.
 *      Читатель без контекста его пропускает.
 *   3. Длина слова. Русское слово длиннее 12 букв — почти всегда
 *      канцеляризм («переинициализация», «взаимообусловленность»).
 *
 * Запуск: node tools/gds-readability.mjs [--json]
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/**
 * Жаргон плагина: слова, которых нет в обычной речи.
 *
 * Список короткий и честный. Сюда НЕ входят:
 *   • обычные русские слова («расхождение», «каталог», «модуль») — их
 *     понимает любой, и записывать их в жаргон значит требовать
 *     переписывать нормальный текст;
 *   • названия команд (`/sprint`) — их видно в интерфейсе;
 *   • термины, которые объяснены подсказкой рядом (см. `explained`).
 */
export const JARGON = [
  'guard',
  'guards',
  'drift',
  'промт',
  'промпт',
  'фронтматтер',
  'хук',
  'хуки',
  'семант',
  'идемпотент',
  'детерминир',
  'валидац',
  'маршрутизац',
  'нормализац',
  'артефакт',
  'интеграц',
  'регресс',
  'инвариант',
  'агрегац',
  'диспетчер',
  'роутер',
  'бандл',
  'офлайн-html',
  'vision',
  'пресет',
]

/**
 * Термины, которые остаются в интерфейсе, но объяснены рядом.
 *
 * Принцип: не заменять слово, а объяснить его. «Токен» не станет понятнее,
 * если назвать его «кусочком текста» в самом заголовке; зато подсказка под
 * заголовком решает задачу и не ломает привычную терминологию.
 *
 * Значение — ключ подсказки в словаре `client.js`.
 */
export const EXPLAINED = {
  токен: 'tokensHint',
  токенов: 'tokensHint',
  контекст: 'contextHint',
  спринт: 'sprintHint',
}

/** Границы предложений: точка, восклицание, вопрос, перевод строки в списке. */
export function sentences(text) {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** Слова: буквы, цифры, дефис. Пунктуация не считается. */
export function words(text) {
  return text.split(/[^\p{L}\p{N}-]+/u).filter((word) => word !== '')
}

/** Средняя длина предложения в словах. */
export function averageSentenceLength(text) {
  const list = sentences(text)
  if (list.length === 0) return 0
  const total = list.reduce((sum, line) => sum + words(line).length, 0)
  return total / list.length
}

/** Доля предложений длиннее `limit` слов. */
export function longSentenceShare(text, limit = 20) {
  const list = sentences(text)
  if (list.length === 0) return 0
  const long = list.filter((line) => words(line).length > limit).length
  return long / list.length
}

/** Найденные жаргонные слова (уникальные, в нижнем регистре). */
export function jargonHits(text) {
  const lower = text.toLowerCase()
  const found = new Set()
  for (const term of JARGON) {
    if (lower.includes(term)) found.add(term)
  }
  return [...found]
}

/**
 * Термины, оставленные в интерфейсе с объяснением.
 *
 * Возвращает те, для которых подсказки НЕТ. Это и есть нарушение: слово
 * осталось, а объяснения рядом не появилось.
 *
 * Проверка нужна потому, что «объяснить, а не заменить» — решение, которое
 * легко нарушить молча: слово вернули в текст, подсказку забыли.
 */
export function unexplainedTerms(text, dictionaryKeys) {
  const lower = text.toLowerCase()
  const missing = new Map()
  for (const [term, hintKey] of Object.entries(EXPLAINED)) {
    if (!lower.includes(term)) continue
    if (dictionaryKeys.has(hintKey)) continue
    // Один и тот же термин в разных формах («токен», «токенов») — одна
    // находка: человеку нужна одна подсказка, а не три одинаковые.
    if (!missing.has(hintKey)) missing.set(hintKey, [])
    missing.get(hintKey).push(term)
  }
  return [...missing.entries()].map(([hintKey, terms]) => `${terms.join('/')} (нет ${hintKey})`)
}

/** Слова длиннее `limit` букв — канцеляризмы. */
export function longWords(text, limit = 12) {
  const found = new Set()
  for (const word of words(text)) {
    if (word.length > limit && /^[а-яё]+$/i.test(word)) found.add(word.toLowerCase())
  }
  return [...found]
}

/**
 * Вырезает блок словаря из `client.js`.
 *
 * ЗАЧЕМ НЕ РЕГУЛЯРКА. Первая версия искала `const RU = {` … `\n}` — и
 * захватывала лишнее: `\s*` в регулярке перескакивает через переводы строк,
 * поэтому в «словарь» попадали объекты стилей ниже. Аудит показывал 302
 * ключа там, где их 86, и находил «жаргон» в CSS. Считаем скобки.
 */
function dictionary(text, name) {
  const start = text.indexOf(`const ${name} = {`)
  if (start < 0) return null
  const open = text.indexOf('{', start)
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(open + 1, i)
    }
  }
  return null
}

/** Тексты, которые видит человек: описания скиллов и команд, подписи страницы. */
export function userFacingTexts(root = ROOT) {
  const texts = []

  // Описания скиллов: человек видит их в каталоге.
  const skillsDir = join(root, 'skills')
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const path = join(skillsDir, entry.name, 'SKILL.md')
    const text = readFileSync(path, 'utf8')
    const match = /^description:\s*(.+)$/m.exec(text)
    if (match === null) continue
    texts.push({ where: `skills/${entry.name}`, kind: 'описание скилла', text: match[1].replace(/^["']|["']$/g, '') })
  }

  // Описания команд: человек видит их в GUI рядом с названием.
  const commands = readFileSync(join(root, 'plugin', 'commands.mjs'), 'utf8')
  for (const match of commands.matchAll(/name:\s*'([\w-]+)',\s*\n\s*description:\s*\n?\s*'([^']+)'/g)) {
    texts.push({ where: `/${match[1]}`, kind: 'описание команды', text: match[2] })
  }

  // Подписи страницы настроек — только русский словарь: английский
  // проверяется теми же правилами, но жаргон у него свой.
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  const ru = dictionary(client, 'RU')
  if (ru !== null) {
    for (const match of ru.matchAll(/^ {6}'?([\w.-]+)'?[ \t]*:[ \t]*'((?:[^'\\]|\\.)+)'/gm)) {
      texts.push({ where: `client.js:${match[1]}`, kind: 'подпись страницы', text: match[2] })
    }
  }

  // Названия запретов: человек видит их в переключателях.
  const live = readFileSync(join(root, 'plugin', 'live.mjs'), 'utf8')
  for (const match of live.matchAll(/title: '([^']+)',\s*\n\s*what: '([^']+)'/g)) {
    texts.push({ where: `live.mjs:${match[1]}`, kind: 'название запрета', text: match[1] })
    texts.push({ where: `live.mjs:${match[1]}:why`, kind: 'объяснение запрета', text: match[2] })
  }

  return texts
}

/** Полный отчёт: по каждому тексту и сводка. */
export function audit(root = ROOT) {
  // Ключи словаря `client.js`: по ним проверяется, что у объяснённого
  // термина действительно есть подсказка.
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  const ru = dictionary(client, 'RU') ?? ''
  const dictionaryKeys = new Set([...ru.matchAll(/^ {6}'?([\w.-]+)'?[ \t]*:/gm)].map((m) => m[1]))

  const rows = userFacingTexts(root).map((item) => ({
    ...item,
    average: averageSentenceLength(item.text),
    longShare: longSentenceShare(item.text),
    jargon: jargonHits(item.text),
    unexplained: unexplainedTerms(item.text, dictionaryKeys),
    longWords: longWords(item.text),
  }))

  const average = rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + row.average, 0) / rows.length
  const withJargon = rows.filter((row) => row.jargon.length > 0).length
  const withUnexplained = rows.filter((row) => row.unexplained.length > 0).length
  const withLong = rows.filter((row) => row.longWords.length > 0).length
  const overLong = rows.filter((row) => row.average > 20).length

  return {
    rows,
    summary: {
      total: rows.length,
      average,
      withJargon,
      withUnexplained,
      withLong,
      overLong,
    },
  }
}

/** Порог: к чему стремимся. Числа — не догма, а ориентир для сравнения. */
export const TARGETS = {
  averageSentence: 20,
  jargonShare: 0.25,
  longWordShare: 0.15,
}

function main(argv) {
  const result = audit()
  const { rows, summary } = result

  if (argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
    return 0
  }

  const problems = rows
    .filter(
      (row) =>
        row.average > TARGETS.averageSentence || row.jargon.length > 0 || row.unexplained.length > 0,
    )
    .sort((a, b) => b.average - a.average)

  for (const row of problems) {
    const parts = [`${row.average.toFixed(1)} сл/предл`]
    if (row.jargon.length > 0) parts.push(`жаргон: ${row.jargon.join(', ')}`)
    if (row.unexplained.length > 0) parts.push(`без объяснения: ${row.unexplained.join(', ')}`)
    if (row.longWords.length > 0) parts.push(`длинные: ${row.longWords.slice(0, 3).join(', ')}`)
    console.log(`${row.where} [${row.kind}] — ${parts.join('; ')}`)
    console.log(`  ${row.text.slice(0, 140)}${row.text.length > 140 ? '…' : ''}`)
  }

  console.log('')
  console.log(`всего текстов: ${summary.total}`)
  console.log(`средняя длина предложения: ${summary.average.toFixed(1)} слов (цель ≤ ${TARGETS.averageSentence})`)
  console.log(`с жаргоном: ${summary.withJargon}`)
  console.log(`терминов без объяснения: ${summary.withUnexplained}`)
  console.log(`с длинными словами: ${summary.withLong}`)
  console.log(`длиннее цели: ${summary.overLong}`)
  return 0
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('gds-readability.mjs')) {
  process.exitCode = main(process.argv.slice(2))
}
