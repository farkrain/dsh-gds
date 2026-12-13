/**
 * Guards — машинные запреты.
 *
 * Guard возвращает причину отказа или `undefined`. Отменить отказ нельзя:
 * guard монотонен, порядок слушателей не превращает запрет в разрешение.
 * Поэтому причина пишется так, чтобы модель поняла, что делать вместо.
 *
 * Разбор команды устроен строго: сначала вырезается текст сообщения коммита,
 * затем команда делится на сегменты по разделителям shell, и проверяется
 * первый токен сегмента. Это исключает ложные срабатывания на упоминание
 * слова в тексте, пути или имени параметра. Проверено практикой: первый же
 * коммит плагина со словом «godot» в сообщении был заблокирован подстрочной
 * проверкой.
 */

/**
 * Расширения файлов, которые считаются кодом проекта.
 *
 * Только исходники. Документы (`.md`), данные (`.yaml`, `.json`) и сцены
 * сюда не входят: их директор правит сам, и это не работа исполнителя.
 * Список расширений, а не «всё, что не документ»: иначе запрет срабатывал
 * бы на `STATE.md` и человек получал бы отказ там, где правка безобидна.
 */
export const CODE_EXTENSIONS = [
  '.gd',
  '.cs',
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.cpp',
  '.cc',
  '.c',
  '.h',
  '.hpp',
  '.lua',
  '.rb',
  '.php',
  '.swift',
  '.sh',
  '.ps1',
]

/**
 * Файл кода ли это.
 *
 * Сравнение по концу имени, а не вхождение подстроки: `app.json` не должен
 * считаться кодом из-за `.json`, а `main.gd` — считаться.
 */
export function isCodePath(path) {
  const value = String(path ?? '').toLowerCase().trim()
  if (value === '') return false
  return CODE_EXTENSIONS.some((ext) => value.endsWith(ext))
}

/**
 * Ищет пути к файлам кода в аргументах `apply_patch`.
 *
 * `apply_patch` принимает не `file_path`, а текст патча, поэтому перебрать
 * аргументы нельзя. Разбираем строки заголовков `*** Update File: путь`,
 * `*** Add File: путь` и `*** Move to: путь`.
 */
export function codePathsInPatch(input) {
  const text = typeof input === 'string' ? input : ''
  if (text === '') return []
  const found = []
  for (const line of text.split('\n')) {
    const match = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/.exec(line.trim())
    if (match === null) continue
    const path = match[1].trim()
    if (isCodePath(path)) found.push(path)
  }
  return found
}

/** Строковое значение аргумента или пустая строка. */
export function argString(args, key) {
  if (!args || typeof args !== 'object') return ''
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

/** Команда shell, если она есть в аргументах. */
export function shellCommand(args) {
  return argString(args, 'command') || argString(args, 'script') || argString(args, 'cmd')
}

/**
 * Убирает текст сообщения коммита из команды: сообщение — данные, не команда.
 * Без этого `git commit -m "чиню godot"` блокируется как запуск движка.
 */
export function stripCommitMessage(command) {
  return command
    .replace(/(-m|--message)(\s*=\s*|\s+)("[^"]*"|'[^']*')/gi, '$1 ""')
    .replace(/(--message=)("[^"]*"|'[^']*')/gi, '$1""')
}

/** Делит команду на простые команды по разделителям shell. */
export function commandSegments(command) {
  return command
    .split(/\r?\n|;|&&|\|\||\|/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
}

/**
 * Первое слово сегмента — то, что реально запускается.
 * Понимает `& cmd`, `Start-Process cmd`, кавычки и пути.
 */
export function firstToken(segment) {
  let text = segment.replace(/^&\s*/, '').trim()
  const startProcess = text.match(/^start-process\s+(.+)$/i)
  if (startProcess) text = startProcess[1].trim()
  const quoted = text.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/)
  if (!quoted) return ''
  return quoted[1] ?? quoted[2] ?? quoted[3] ?? ''
}

/** Похоже ли слово на имя исполняемого файла движка. */
export function looksLikeGodot(token) {
  const base = token.replace(/^.*[\\/]/, '')
  return /^godot(\.exe)?$/i.test(base) || /^godot_v[^\\/]*\.exe$/i.test(base)
}

/** Есть ли в команде реальный запуск движка. */
export function invokesGodot(command) {
  return commandSegments(command).some((segment) => looksLikeGodot(firstToken(segment)))
}

/** Есть ли в команде реальный `git push`. */
export function invokesGitPush(command) {
  return commandSegments(command).some((segment) => {
    const tokens = segment.replace(/^&\s*/, '').trim().split(/\s+/)
    return /^git(\.exe)?$/i.test(tokens[0] ?? '') && /^push$/i.test(tokens[1] ?? '')
  })
}

/** Программы, которые могут запустить чужой скрипт. */
const SHELL_HOSTS = /^(pwsh|powershell|bash|sh|node)$/i

/** Имя самого скрипта инициализации: с расширением, не голое слово. */
const DSGS_INIT_SCRIPT = /^dsgs-init\.(ps1|mjs)$/i

/** Имя файла без кавычек и каталога. */
function baseName(token) {
  return token.replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '')
}

/**
 * Запускается ли скрипт инициализации DSGS.
 *
 * Проверяется именно запуск: либо первый токен сегмента — сам скрипт
 * (`& "C:\...\dsgs-init.ps1"`), либо первый токен — оболочка, а среди её
 * аргументов есть путь к этому скрипту (`pwsh -File ...`).
 *
 * Прежняя подстрочная проверка блокировала любое упоминание имени: чтение
 * самого скилла через `Get-ChildItem ...\skills\dsgs-init` и даже
 * `node tools/check.mjs --name dsgs-init` считались инициализацией.
 * Голое слово без расширения запуском не является.
 */
export function invokesDsgsInit(command) {
  return commandSegments(stripCommitMessage(command)).some((segment) => {
    const tokens = segment
      .replace(/^&\s*/, '')
      .trim()
      .split(/\s+/)
      .filter((token) => token !== '')
    if (tokens.length === 0) return false

    const first = baseName(tokens[0])
    if (DSGS_INIT_SCRIPT.test(first)) return true
    if (!SHELL_HOSTS.test(first.replace(/\.exe$/i, ''))) return false
    return tokens.slice(1).some((token) => DSGS_INIT_SCRIPT.test(baseName(token)))
  })
}

/** Абсолютный ли путь (Windows или POSIX). */
export function isAbsolutePath(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

/**
 * Собирает включённые запреты. Каждый — чистая функция
 * (execution) => reason | undefined, чтобы её можно было проверить тестом
 * без поднятия всего плагина.
 *
 * `isOn` — необязательный источник живых флагов. Если он передан, каждый
 * guard спрашивает его при вызове, а не при сборке. Без этого тумблер на
 * странице настроек менял бы `cfg`, но не поведение: guard уже собран, и
 * флаг в нём застыл. Это ровно тот случай, когда «тумблер не работает»
 * выглядит как ошибка интерфейса, а на деле ошибка в том, где читается флаг.
 *
 * По умолчанию `isOn` берёт значения из `cfg` — прежнее поведение сохраняется.
 */
export function buildGuards(cfg, isOn, options = {}) {
  const g = cfg.guards
  const guards = []
  const on = (key) => (typeof isOn === 'function' ? isOn(key) === true : g[key] === true)

  // С живыми флагами все guard-функции регистрируются всегда, а решают при
  // вызове. Иначе включение тумблера после активации не сработало бы: guard
  // с выключенным флагом просто не попал бы в список, и включить его было бы
  // нечем — до следующей перезагрузки плагина.
  const live = typeof isOn === 'function'
  const active = (key) => (live ? true : g[key] === true)

  if (active('godotInShell')) {
    guards.push((exec) => {
      if (!on('godotInShell')) return undefined
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!invokesGodot(stripCommitMessage(command))) return undefined
      return (
        'Запуск Godot из shell запрещён: песочница блокирует запись user://, ' +
        'процесс падает с signal 11. Используйте инструменты godot_* ' +
        '(godot_run, godot_headless, godot_screenshot).'
      )
    })
  }

  if (active('relativeGodotPath')) {
    guards.push((exec) => {
      if (!on('relativeGodotPath')) return undefined
      if (!exec.name.startsWith('godot_')) return undefined
      const path = argString(exec.arguments, 'project_path')
      if (path === '' || isAbsolutePath(path)) return undefined
      return (
        `Относительный project_path "${path}" даёт пустой вывод и exit_code -1. ` +
        'Передайте абсолютный путь к каталогу с project.godot.'
      )
    })
  }

  if (active('gitPush')) {
    guards.push((exec) => {
      if (!on('gitPush')) return undefined
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!invokesGitPush(stripCommitMessage(command))) return undefined
      return (
        'Пуш защищённой ветки требует разрешения владельца. ' +
        'Попросите подтверждение, затем повторите вызов.'
      )
    })
  }

  if (active('migrateAlpha')) {
    guards.push((exec) => {
      if (!on('migrateAlpha')) return undefined
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!/era_alpha/i.test(command)) return undefined
      if (!/migrate|rollback/i.test(command)) return undefined
      return (
        'Миграции и откат на era_alpha запрещены: это игровые данные, ' +
        'откат схемы их уничтожит. Используйте era_test.'
      )
    })
  }

  if (active('dsgsInit')) {
    guards.push((exec) => {
      if (!on('dsgsInit')) return undefined
      if (!/^(pwsh|bash)$/.test(exec.name)) return undefined
      const command = shellCommand(exec.arguments)
      if (!command) return undefined
      if (!invokesDsgsInit(command)) return undefined
      return (
        'DSGS заменён плагином dsh-gds. Повторная инициализация вернёт удалённые ' +
        'файлы и создаст второй источник правил. Если нужно намеренно — подтвердите у владельца.'
      )
    })
  }

  if (active('archiveWrite')) {
    guards.push((exec) => {
      if (!on('archiveWrite')) return undefined
      if (!/^(write|edit)$/.test(exec.name)) return undefined
      const path = argString(exec.arguments, 'file_path')
      if (!/[\\/]\.archive[\\/]/i.test(path) && !/[\\/]\.archive$/i.test(path)) return undefined
      return 'Архив неизменяем: содержимое .archive/ хранится как есть.'
    })
  }

  if (active('codeWithoutPlan')) {
    guards.push((exec) => {
      if (!on('codeWithoutPlan')) return undefined
      if (!/^(write|edit)$/.test(exec.name)) return undefined
      const path = argString(exec.arguments, 'file_path')
      if (!/([\\/](src|server|proto)[\\/])/i.test(path)) return undefined
      return (
        'Перед правкой кода покажите по-русски, что изменится, и получите «да». ' +
        'Сначала описание — потом код.'
      )
    })
  }

  if (active('codeByDirector')) {
    guards.push((exec) => {
      if (!on('codeByDirector')) return undefined
      if (!/^(write|edit|apply_patch)$/.test(exec.name)) return undefined

      // Путь берётся из аргумента, а для apply_patch — из заголовков патча.
      let paths = []
      if (exec.name === 'apply_patch') {
        paths = codePathsInPatch(argString(exec.arguments, 'input'))
      } else {
        const path = argString(exec.arguments, 'file_path')
        if (isCodePath(path)) paths = [path]
      }
      if (paths.length === 0) return undefined

      // Сам плагин — инструмент разработки, а не код игры. Правка его
      // директором не отнимает работу у исполнителя.
      if (typeof options.isOwnPath === 'function' && paths.every((path) => options.isOwnPath(path) === true)) {
        return undefined
      }

      // Fail closed: без идентификатора сессии неизвестно, была ли передача,
      // и открывать доступ к коду нельзя. Пустой id не спрашиваем у реестра —
      // иначе «нет агента» совпало бы с «передача была».
      const sessionId = exec.agent !== undefined && exec.agent !== null ? String(exec.agent.id ?? '') : ''
      if (
        sessionId !== '' &&
        typeof options.isDelegated === 'function' &&
        options.isDelegated(sessionId) === true
      ) {
        return undefined
      }

      const first = paths[0]
      return (
        `Код правит исполнитель: файл ${first} относится к коду проекта. ` +
        'Облачная модель — директор: ставит задачу и принимает результат. ' +
        'Вызовите executor_ready (он поднимет локальную модель, если она не запущена), ' +
        'затем передайте задачу через subagent с моделью исполнителя. ' +
        'Документы и данные (`.md`, `.yaml`, `.json`) правьте сами — запрет их не касается.'
      )
    })
  }

  return guards
}
