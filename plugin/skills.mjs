/**
 * Скиллы плагина.
 *
 * Зачем свои: исходные скиллы приходят от сторонних плагинов, которые мы
 * отключаем ради их внедрённого промта. Копировать чужой текст нельзя — он
 * вернёт то же противоречие. Поэтому скиллы написаны на русском под проект.
 *
 * Формат файла — `skills/<имя>/SKILL.md` с frontmatter между `---`.
 * Полноценный YAML-парсер плагину недоступен (нет зависимостей), но для
 * нескольких скалярных пар он не нужен.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Разбирает файл скилла: frontmatter и тело.
 * Поддерживает простые пары `key: value` и снятие кавычек.
 */
export function parseSkillFile(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
  if (!match) return null
  const [, frontmatter, body] = match

  const fields = {}
  for (const line of frontmatter.split(/\r?\n/)) {
    const pair = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/)
    if (!pair) continue
    let value = pair[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    fields[pair[1]] = value
  }

  if (!fields.name || !fields.description) return null
  return {
    name: fields.name,
    description: fields.description,
    whenToUse: fields.whenToUse,
    content: body.trim(),
  }
}

/**
 * Регистрирует скиллы из каталога. Возвращает имена зарегистрированных.
 * Ошибка одного скилла не отменяет остальные.
 */
export function registerSkills(scoped, log, skillsDir) {
  let entries
  try {
    entries = readdirSync(skillsDir, { withFileTypes: true })
  } catch (error) {
    log.warn(`каталог скиллов не прочитан: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }

  const registered = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = join(skillsDir, entry.name, 'SKILL.md')
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }

    const parsed = parseSkillFile(text)
    if (!parsed) {
      log.warn(`скилл ${entry.name} пропущен: нет frontmatter с name/description`)
      continue
    }

    try {
      scoped.skills.register({
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
        content: parsed.content,
        source: 'bundled',
        path: file,
        invocation: { modelInvocable: true, userInvocable: true },
      })
      registered.push(parsed.name)
    } catch (error) {
      log.warn(
        `скилл ${entry.name} не зарегистрирован: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return registered
}
