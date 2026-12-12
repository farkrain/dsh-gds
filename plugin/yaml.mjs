/**
 * Минимальный YAML: разбор и запись.
 *
 * Зачем свой: связанный бандл не видит `yaml` из node_modules (та же причина,
 * по которой нет `export const Config`), а `production/roadmap.yaml` —
 * формат, зафиксированный ТЗ. Тянуть полноценный парсер некуда.
 *
 * Поддерживается ровно то, что нужно плану работ:
 *   • словари `ключ: значение`;
 *   • списки `- значение` и `- ключ: значение`;
 *   • вложенность по отступам;
 *   • скаляры: строка, число, булево, null, дата-как-строка;
 *   • однострочные списки `[a, b]`;
 *   • комментарии `#` и пустые строки;
 *   • кавычки снимаются.
 *
 * НЕ поддерживается намеренно: якоря, многострочные блоки `|` и `>`,
 * теги, слияния. Если они понадобятся — это признак, что формат выбрали
 * не тот, и лучше это заметить, чем тихо разобрать неправильно.
 */

/** Скаляр: снимает кавычки и приводит простые типы. */
export function parseScalar(raw) {
  const value = String(raw).trim()
  if (value === '' || value === '~' || value === 'null') return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+$/.test(value)) {
    const number = Number(value)
    if (Number.isSafeInteger(number)) return number
    return value
  }
  if (/^-?\d+\.\d+$/.test(value)) return Number(value)
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return unquote(value)
  }
  // Однострочный список.
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (inner === '') return []
    return inner.split(',').map((part) => parseScalar(part))
  }
  // Однострочный пустой словарь.
  if (value === '{}') return {}
  return value
}

/**
 * Снимает кавычки и разворачивает экранирование.
 *
 * ЗАЧЕМ НЕ ПРОСТО `slice(1, -1)`. В одинарных кавычках YAML удваивает
 * апостроф: `'Кнопка ''Отмена'''` — это строка `Кнопка 'Отмена'`. Простое
 * снятие кавычек оставляло удвоение в тексте, и оно попадало в документ.
 * Проверено на переносе плана: заголовки с апострофом доезжали как
 * `Кнопка ''Отмена''`.
 *
 * В двойных кавычках работают обратные слэши: `\\"` — кавычка, `\\\\` —
 * слэш, `\\n` — перевод строки.
 */
function unquote(value) {
  const quote = value[0]
  const inner = value.slice(1, -1)
  if (quote === "'") return inner.replace(/''/g, "'")
  return inner.replace(/\\(["\\nt])/g, (_, char) => {
    if (char === 'n') return '\n'
    if (char === 't') return '\t'
    return char
  })
}

/** Убирает комментарий, не задевая `#` внутри кавычек. */
function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quote === null && (char === '"' || char === "'")) {
      quote = char
      continue
    }
    if (quote !== null && char === quote) {
      quote = null
      continue
    }
    if (quote === null && char === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i)
    }
  }
  return line
}

/** Отступ строки в пробелах. Табы запрещены: они ломают вложенность. */
function indentOf(line) {
  const match = line.match(/^( *)/)
  return match === null ? 0 : match[1].length
}

/**
 * Разбирает YAML-подмножество. Возвращает объект или массив.
 * На структурной ошибке бросает с номером строки: молча вернуть половину
 * данных хуже, чем сказать, где сломалось.
 */
export function parseYaml(text) {
  const source = String(text).replace(/^\uFEFF/, '')
  const lines = []
  const rawLines = source.split(/\r?\n/)
  for (const [index, raw] of rawLines.entries()) {
    const withoutComment = stripComment(raw)
    if (withoutComment.trim() === '') continue
    if (/^\s*\t/.test(withoutComment)) {
      throw new Error(`строка ${index + 1}: отступ табуляцией не поддерживается`)
    }
    lines.push({ number: index + 1, indent: indentOf(withoutComment), text: withoutComment.trim() })
  }

  if (lines.length === 0) return null

  let cursor = 0

  /**
   * Блочный скаляр: `|` (как есть) или `>` (свёрнутый).
   *
   * Нужен для патчей Cordis: там длинные тексты секций промта пишутся
   * именно так. Без него собственный парсер не может прочитать даже
   * собственный патч плагина — и приходилось разбирать YAML регулярками,
   * то есть вторым способом читать тот же файл.
   *
   * `rawLines` — исходные строки без снятия комментариев: внутри блока `#`
   * это обычный текст, а не начало комментария.
   */
  function readBlockScalar(headerIndent, style, startLine) {
    const collected = []
    let blockIndent = -1
    let lastConsumed = startLine
    for (let i = startLine; i < rawLines.length; i += 1) {
      const raw = rawLines[i]
      if (raw.trim() === '') {
        collected.push('')
        continue
      }
      const indentation = indentOf(raw)
      if (indentation <= headerIndent) break
      if (blockIndent < 0) blockIndent = indentation
      // Отступ блока задаёт первая непустая строка; более глубокие
      // отступы сохраняются как часть текста.
      collected.push(raw.slice(Math.min(blockIndent, indentation)))
      lastConsumed = i + 1
    }

    // Хвостовые пустые строки в блок не входят.
    while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()

    const value =
      style === '|'
        ? collected.join('\n')
        : // Свёрнутый: одиночные переводы становятся пробелами, пустая
          // строка — переводом строки. Так же ведёт себя YAML для `>`.
          collected
            .reduce((acc, line) => {
              if (line === '') return `${acc}\n`
              if (acc === '' || acc.endsWith('\n')) return acc + line
              return `${acc} ${line}`
            }, '')
            .replace(/\n+$/, '')

    return { value, lastConsumed }
  }

  /** Разбирает блок начиная с текущей строки и её отступа. */
  function parseBlock(indent) {
    const first = lines[cursor]
    if (first === undefined || first.indent < indent) return null

    if (first.text.startsWith('- ') || first.text === '-') return parseList(first.indent)
    return parseMap(first.indent)
  }

  function parseList(indent) {
    const items = []
    while (cursor < lines.length) {
      const line = lines[cursor]
      if (line.indent < indent) break
      if (line.indent > indent) {
        throw new Error(`строка ${line.number}: неожиданный отступ внутри списка`)
      }
      if (!line.text.startsWith('-')) break

      const rest = line.text === '-' ? '' : line.text.slice(2).trim()
      cursor += 1

      if (rest === '') {
        // Элемент-контейнер: всё вложенное идёт следующим блоком.
        items.push(parseBlock(indent + 1))
        continue
      }

      const pair = rest.match(/^([^:]+):\s*(.*)$/)
      if (pair === null) {
        items.push(parseScalar(rest))
        continue
      }

      // Элемент-словарь: первая пара в строке, остальные — вложенными строками.
      const entry = {}
      const key = pair[1].trim()
      const value = pair[2].trim()

      if (value === '') {
        // Пустое значение: вложенный блок, если следующий отступ больше.
        // Без этой ветки патчи Cordis не читаются: их верхний уровень —
        // `- insert:` со списком на большем отступе.
        const next = lines[cursor]
        entry[key] = next !== undefined && next.indent > indent ? parseBlock(next.indent) : null
      } else {
        entry[key] = parseScalar(value)
      }

      const nested = parseMapAt(indent + 2, entry)
      items.push(nested)
    }
    return items
  }

  /** Дочитывает пары словаря в уже существующий объект. */
  function parseMapAt(indent, target) {
    while (cursor < lines.length) {
      const line = lines[cursor]
      if (line.indent < indent) break
      if (line.indent > indent) {
        throw new Error(`строка ${line.number}: неожиданный отступ`)
      }
      if (line.text.startsWith('-')) break

      const pair = line.text.match(/^([^:]+):\s*(.*)$/)
      if (pair === null) {
        throw new Error(`строка ${line.number}: ожидалось «ключ: значение»`)
      }
      const key = pair[1].trim()
      const rest = pair[2].trim()
      const lineNumber = line.number
      cursor += 1

      // Блочный скаляр: `|` или `>` (с индикаторами `-`, `+` после).
      const blockStyle = /^([|>])[-+]?$/.exec(rest)
      if (blockStyle !== null) {
        const block = readBlockScalar(indent, blockStyle[1], lineNumber)
        target[key] = block.value
        // Пропускаем строки, вошедшие в блок: их номер не больше
        // последнего занятого.
        while (cursor < lines.length && lines[cursor].number <= block.lastConsumed) cursor += 1
        continue
      }

      if (rest !== '') {
        target[key] = parseScalar(rest)
        continue
      }

      // Пустое значение: вложенный блок, если следующий отступ больше.
      const next = lines[cursor]
      if (next !== undefined && next.indent > indent) {
        target[key] = parseBlock(next.indent)
      } else {
        target[key] = null
      }
    }
    return target
  }

  function parseMap(indent) {
    return parseMapAt(indent, {})
  }

  const result = parseBlock(lines[0].indent)
  if (cursor < lines.length) {
    throw new Error(`строка ${lines[cursor].number}: лишние данные после блока`)
  }
  return result
}

/** Нужны ли кавычки вокруг строки. */
function needsQuotes(value) {
  if (value === '') return true
  if (/^[\s]|[\s]$/.test(value)) return true
  if (/^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(value)) return true
  if (/^[\[\]{}&*!|>'"%@`,#]/.test(value)) return true
  if (value.includes(': ') || value.includes(' #') || value.endsWith(':')) return true
  return false
}

/** Скаляр в строку YAML. */
function formatScalar(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return `[${value.map((item) => formatScalar(item)).join(', ')}]`
  }
  // Пустой словарь — единственный объект, который пишется в строку.
  if (typeof value === 'object') {
    if (Object.keys(value).length === 0) return '{}'
    return JSON.stringify(value)
  }
  const text = String(value)
  return needsQuotes(text) ? JSON.stringify(text) : text
}

/**
 * Значение-контейнер: вложенная структура, которую надо писать блоком.
 * Пустые массивы и словари блока не требуют — они пишутся в строку как `[]`
 * и `{}`, иначе при чтении превратились бы в null.
 */
function isBlock(value) {
  if (value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.length > 0
  return Object.keys(value).length > 0
}

/**
 * Записывает данные обратно в YAML.
 *
 * Пустые массивы и объекты пишутся как `[]` и `{}`: иначе при повторном
 * чтении они превратились бы в null, и различие «нет поля» / «пустой список»
 * потерялось бы.
 */
export function stringifyYaml(value, indent = 0) {
  const pad = ' '.repeat(indent)
  const lines = []

  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const entries = Object.entries(item)
        if (entries.length === 0) {
          lines.push(`${pad}- {}`)
          continue
        }
        const [firstKey, firstValue] = entries[0]
        if (isBlock(firstValue)) {
          lines.push(`${pad}- ${firstKey}:`)
          lines.push(stringifyYaml(firstValue, indent + 4))
        } else {
          lines.push(`${pad}- ${firstKey}: ${formatScalar(firstValue)}`)
        }
        for (const [key, nested] of entries.slice(1)) {
          if (isBlock(nested)) {
            lines.push(`${pad}  ${key}:`)
            lines.push(stringifyYaml(nested, indent + 4))
          } else {
            lines.push(`${pad}  ${key}: ${formatScalar(nested)}`)
          }
        }
        continue
      }
      lines.push(`${pad}- ${formatScalar(item)}`)
    }
    return lines.join('\n')
  }

  for (const [key, nested] of Object.entries(value)) {
    if (isBlock(nested)) {
      lines.push(`${pad}${key}:`)
      lines.push(stringifyYaml(nested, indent + 2))
      continue
    }
    lines.push(`${pad}${key}: ${formatScalar(nested)}`)
  }

  return lines.join('\n')
}
