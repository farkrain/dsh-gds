/**
 * Сканирование проекта при импорте (ТЗ §13.2).
 *
 * Порядок из ТЗ:
 *   1. копировать слиянием — это делает importProject;
 *   2. просканировать: структура, языки, движок, документы, тесты, git;
 *   3. отчёт «что нашёл» по-русски;
 *   4. сгенерировать недостающие документы **на утверждение**.
 *
 * Шаг 4 здесь только готовит предложение: список документов, которых нет.
 * Создавать их молча нельзя — это противоречит правилу «документ раньше кода»:
 * человек должен увидеть, что ему предлагают, прежде чем файл появится.
 *
 * Сканирование ничего не меняет на диске. Это важно: отчёт нужен и для
 * `--check`, и до импорта, чтобы человек понимал, что копирует.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** Расширения по языкам: имя языка → расширения. */
export const LANGUAGES = {
  GDScript: ['.gd'],
  CSharp: ['.cs'],
  CPlusPlus: ['.cpp', '.cc', '.cxx', '.h', '.hpp'],
  C: ['.c'],
  JavaScript: ['.js', '.mjs', '.cjs'],
  TypeScript: ['.ts', '.tsx'],
  Python: ['.py'],
  Rust: ['.rs'],
  Lua: ['.lua'],
  Shader: ['.gdshader', '.shader', '.hlsl', '.glsl'],
  Markdown: ['.md'],
  JSON: ['.json'],
  YAML: ['.yml', '.yaml'],
}

/** Маркеры движка: файл → движок. */
export const ENGINE_MARKERS = [
  ['project.godot', 'Godot'],
  ['ProjectSettings/ProjectVersion.txt', 'Unity'],
  ['Assets', 'Unity'],
  ['*.uproject', 'Unreal'],
  ['GameMaker Studio 2', 'GameMaker'],
  ['*.gmx', 'GameMaker'],
  ['engine.cfg', 'Defold'],
]

/**
 * Каталоги, которые не считаются содержимым проекта.
 *
 * Первая группа — служебные каталоги самих инструментов (git, сборка).
 * Вторая — тулчейны и кэши зависимостей: на живом проекте `tools/` содержал
 * android-sdk, go, mingw64, pgdata, pgsql и gopath — 88 000 файлов, и отчёт
 * «файлов: 30001, обход остановлен» не говорил ничего. Считать чужие
 * тулчейны содержимым проекта бессмысленно: они не часть работы.
 */
export const SKIP_DIRS = [
  // Служебное и сборочное
  '.git',
  'node_modules',
  '.godot',
  '.import',
  'Library',
  'Temp',
  'obj',
  'bin',
  '.archive',
  'var',
  '.verify-logs',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
  'target',
  '.gradle',
  'Pods',
  'vendor',
  // Тулчейны и кэши
  'android-sdk',
  'jdk',
  'mingw64',
  'msys64',
  'gocache',
  'gopath',
  'gotmp',
  'pgdata',
  'pgsql',
  'site-packages',
  'sdks',
  '.cache',
  'cache',
  'caches',
]

/**
 * Предел обхода: импорт не должен превращаться в многочасовое чтение.
 *
 * Экспортируется, чтобы у сканера и импорта был **один** предел. Раньше их
 * было два (30 000 и 20 000): сканер честно писал «22 178 файлов», а импорт
 * молча копировал 20 000 и терял две тысячи. Разные числа для одного вопроса
 * — это ошибка, а не настройка.
 */
export const MAX_FILES = 30000

/**
 * Что считается документом проекта.
 *
 * Файлов инструкций других инструментов здесь нет намеренно: плагин
 * самостоятельный и не ищет чужое наследство. Если такой файл в папке
 * окажется, сканер просто не назовёт его документом проекта — и не будет
 * советовать его читать.
 */
const DOC_NAMES = [
  'README.md',
  'GDD.md',
  'game-concept.md',
  'design.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
]

/**
 * Сканирует каталог и возвращает находки.
 *
 * @param dir каталог проекта
 * @param options `{ limit }` — предел файлов
 * @returns `{ root, files, dirs, languages, engine, engineVersion, docs, tests, git, truncated }`
 */
export function scanProject(dir, options = {}) {
  const root = String(dir ?? '')
  const limit = options.limit ?? MAX_FILES

  const result = {
    root,
    files: 0,
    dirs: 0,
    languages: {},
    engine: null,
    engineVersion: '',
    docs: [],
    tests: [],
    git: false,
    gitBranch: '',
    truncated: false,
    topLevel: [],
    packageFiles: [],
    skipped: [],
  }

  if (root === '' || !existsSync(root)) return result

  // Верхний уровень — чтобы отчёт начинался с понятного «что это за папка».
  try {
    result.topLevel = readdirSync(root, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.'))
      .slice(0, 30)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
  } catch {
    /* каталог не читается — отчёт будет пустым, это честно */
  }

  // Обратный индекс расширение → язык, чтобы не перебирать словарь на файл.
  const byExtension = new Map()
  for (const [language, extensions] of Object.entries(LANGUAGES)) {
    for (const extension of extensions) byExtension.set(extension.toLowerCase(), language)
  }

  let seen = 0
  const walk = (relativePath) => {
    if (seen > limit) {
      result.truncated = true
      return
    }
    let entries
    try {
      entries = readdirSync(join(root, relativePath), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (seen > limit) {
        result.truncated = true
        return
      }
      const name = entry.name
      const path = relativePath === '' ? name : `${relativePath}/${name}`
      if (SKIP_DIRS.includes(name)) {
        if (entry.isDirectory()) result.skipped.push(path)
        continue
      }

      if (entry.isDirectory()) {
        result.dirs += 1
        // Тесты ищутся по имени каталога: `tests/`, `test/`, `spec/`.
        if (/^(tests?|spec|specs)$/i.test(name)) result.tests.push(`${path}/`)
        walk(path)
        continue
      }
      if (!entry.isFile()) continue

      seen += 1
      result.files += 1

      const extension = name.includes('.') ? `.${name.split('.').pop().toLowerCase()}` : ''
      const language = byExtension.get(extension)
      if (language !== undefined) {
        result.languages[language] = (result.languages[language] ?? 0) + 1
      }

      // Документы: по имени файла и по каталогу `docs/`.
      if (DOC_NAMES.includes(name) || /^GDD[-.].*\.md$/i.test(name)) {
        result.docs.push(path)
      } else if (path.startsWith('docs/') && extension === '.md') {
        result.docs.push(path)
      }

      // Тестовые файлы: по имени.
      if (/\.(test|spec)\.(js|mjs|ts|py|cs)$/i.test(name) || /^test_.*\.py$/i.test(name)) {
        result.tests.push(path)
      }

      // Пакетные файлы — признак технологии.
      if (['package.json', 'pyproject.toml', 'Cargo.toml', '*.csproj', '*.sln', 'go.mod'].includes(name)) {
        result.packageFiles.push(path)
      }
      if (name.endsWith('.csproj') || name.endsWith('.sln')) result.packageFiles.push(path)

      // Маркеры движка по имени файла.
      if (name === 'project.godot') result.engine = result.engine ?? 'Godot'
      if (name === 'ProjectVersion.txt' && path.includes('ProjectSettings')) {
        result.engine = 'Unity'
        result.engineVersion = readEngineVersion(join(root, path), 'm_EditorVersion:')
      }
      if (name.endsWith('.uproject')) result.engine = result.engine ?? 'Unreal'
      if (name === 'engine.cfg') result.engine = result.engine ?? 'Defold'
    }
  }

  walk('')

  // Версия Godot — из project.godot: `config/features=PackedStringArray("4.4")`.
  if (result.engine === 'Godot') {
    try {
      const text = readTextFile(join(root, 'project.godot'))
      const match = /config\/features\s*=\s*PackedStringArray\(([^)]*)\)/.exec(text)
      if (match !== null) {
        const version = /"(\d+\.\d+)"/.exec(match[1])
        if (version !== null) result.engineVersion = version[1]
      }
    } catch {
      /* версия не нашлась — не беда */
    }
  }

  result.git = existsSync(join(root, '.git'))
  if (result.git) result.gitBranch = readGitBranch(join(root, '.git', 'HEAD'))

  return result
}

/** Читает файл, не падая на отсутствии. */
function readTextFile(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Ветка из `.git/HEAD`: `ref: refs/heads/main` → `main`. */
export function readGitBranch(headPath) {
  try {
    const text = readFileSync(headPath, 'utf8').trim()
    const match = /^ref:\s*refs\/heads\/(.+)$/.exec(text)
    if (match !== null) return match[1]
    // Отсоединённый HEAD: там хеш коммита.
    return text.length >= 7 ? `отсоединён (${text.slice(0, 7)})` : ''
  } catch {
    return ''
  }
}

/** Версия движка из файла Unity. */
function readEngineVersion(path, prefix) {
  try {
    const text = readFileSync(path, 'utf8')
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith(prefix)) return line.slice(prefix.length).trim()
    }
    return ''
  } catch {
    return ''
  }
}

/**
 * Отчёт «что нашёл» по-русски (ТЗ §13.2 шаг 3).
 *
 * Пишется для человека, а не для машины: сначала что это за папка, потом
 * чем она сделана, потом что в ней уже есть из нужного.
 */
export function describeScan(scan) {
  const lines = []

  const isEmpty = scan.files === 0 && scan.dirs === 0
  if (isEmpty) {
    lines.push('Папка пустая.')
    return lines.join('\n')
  }

  lines.push(`Файлов: ${scan.files}, каталогов: ${scan.dirs}`)
  if (scan.truncated) lines.push('Внимание: обход остановлен по пределу, список неполный.')
  if (Array.isArray(scan.skipped) && scan.skipped.length > 0) {
    const shown = scan.skipped.slice(0, 8).join(', ')
    const more = scan.skipped.length > 8 ? `, … ещё ${scan.skipped.length - 8}` : ''
    lines.push(`Не считалось (служебное и тулчейны): ${shown}${more}`)
  }

  if (scan.topLevel.length > 0) {
    lines.push(`Верхний уровень: ${scan.topLevel.join(', ')}`)
  }

  const languages = Object.entries(scan.languages).sort((a, b) => b[1] - a[1])
  if (languages.length === 0) {
    lines.push('Кода не найдено.')
  } else {
    const text = languages
      .slice(0, 6)
      .map(([language, count]) => `${language} (${count})`)
      .join(', ')
    lines.push(`Языки: ${text}`)
  }

  if (scan.engine !== null) {
    lines.push(`Движок: ${scan.engine}${scan.engineVersion === '' ? '' : ` ${scan.engineVersion}`}`)
  } else {
    lines.push('Движок: не определён')
  }

  lines.push(`Git: ${scan.git ? `да${scan.gitBranch === '' ? '' : `, ветка ${scan.gitBranch}`}` : 'нет'}`)

  if (scan.docs.length > 0) {
    lines.push(`Документы: ${scan.docs.length} (${scan.docs.slice(0, 5).join(', ')}${scan.docs.length > 5 ? ', …' : ''})`)
  } else {
    lines.push('Документы: нет')
  }

  if (scan.tests.length > 0) {
    lines.push(`Тесты: ${scan.tests.length} (${scan.tests.slice(0, 5).join(', ')}${scan.tests.length > 5 ? ', …' : ''})`)
  } else {
    lines.push('Тесты: нет')
  }

  if (scan.packageFiles.length > 0) {
    lines.push(`Пакеты: ${scan.packageFiles.slice(0, 5).join(', ')}`)
  }

  return lines.join('\n')
}

/**
 * Шаг 4: какие документы проекта отсутствуют.
 *
 * Возвращает предложение, а не создаёт файлы: человек должен согласиться.
 * Каждый пункт объясняет, зачем он нужен, — иначе список выглядит как
 * навязанная бюрократия.
 */
export function proposeDocuments(scan, templates) {
  const has = new Set((scan.docs ?? []).map((path) => basename(path).toLowerCase()))
  const proposals = []

  const wanted = [
    {
      file: 'docs/SPEC.md',
      title: 'SPEC.md — что строим',
      why: 'Без него агент не знает цели и начинает угадывать.',
      present: has.has('spec.md'),
      template: 'docs/SPEC.md',
    },
    {
      file: 'docs/PLAN.md',
      title: 'PLAN.md — крупные задачи',
      why: 'Иначе работа идёт одной огромной сессией без проверяемых шагов.',
      present: has.has('plan.md'),
      template: 'docs/PLAN.md',
    },
    {
      file: 'design/gdd/INDEX.md',
      title: 'INDEX.md — роутер документации',
      why: 'Документация читается точечно; без роутера читается всё сразу.',
      present: has.has('index.md'),
      template: 'design/gdd/INDEX.md',
    },
    {
      file: 'STATE.md',
      title: 'STATE.md — где мы сейчас',
      why: 'Одна страница вместо чтения истории; делает следующий запуск коротким.',
      present: has.has('state.md'),
      template: 'STATE.md',
    },
  ]

  for (const item of wanted) {
    if (item.present) continue
    proposals.push({ file: item.file, title: item.title, why: item.why, template: item.template })
  }

  // Уже существующие документы, которые стоит прочитать перед правками.
  const existing = []
  for (const doc of scan.docs ?? []) {
    const name = basename(doc).toLowerCase()
    if (['readme.md', 'gdd.md', 'game-concept.md', 'agents.md', 'claude.md'].includes(name)) {
      existing.push(doc)
    }
  }

  return { proposals, existing, templatesReady: Array.isArray(templates) }
}

/**
 * Чего не хватает в проекте — дешёвая проверка, без обхода файлов.
 *
 * ПОЧЕМУ НЕ `scanProject`. Обход 22 тысяч файлов на старте каждой сессии —
 * это секунды ожидания и мегабайты чтения ради списка из пяти строк.
 * Наличие файлов проверяется одним `existsSync` на каждый: те же ответы,
 * цена — микрометры.
 *
 * Заменяет хук `detect-gaps` из DSGS: тот собирал список «чего не хватает»
 * для панели состояния. Здесь список идёт на вкладку «Обзор».
 *
 * @param dir каталог проекта
 * @param config конфигурация плагина (пути берутся из неё, а не угадываются)
 * @returns `[{ file, title, why }]` — только отсутствующее
 */
export function detectGaps(dir, config = {}) {
  const paths = {
    plan: config?.memory?.plan ?? 'docs/PLAN.md',
    state: config?.memory?.state ?? 'STATE.md',
    sprint: config?.sprint?.file ?? 'production/sprint.yaml',
    pending: config?.sprint?.pendingFile ?? 'docs/DECISIONS-PENDING.md',
    index: 'design/gdd/INDEX.md',
  }

  const wanted = [
    {
      key: 'state',
      title: 'STATE.md — где мы сейчас',
      why: 'Без него новая сессия читает историю, чтобы понять, на чём остановились.',
    },
    {
      key: 'plan',
      title: 'план крупных задач',
      why: 'Без него работа идёт одной большой сессией без проверяемых шагов.',
    },
    {
      key: 'sprint',
      title: 'план спринта',
      why: 'Без него нечего брать в работу: задачи живут в нём, а не в голове.',
    },
    {
      key: 'index',
      title: 'индекс документации',
      why: 'Без него документация читается целиком вместо нужного раздела.',
    },
    {
      key: 'pending',
      title: 'список отложенных решений',
      why: 'Без него вопросы, которые не блокируют работу, теряются.',
    },
  ]

  const gaps = []
  for (const item of wanted) {
    const relative = paths[item.key]
    if (relative === undefined || relative === '') continue
    try {
      if (existsSync(join(dir, relative))) continue
    } catch {
      /* путь не проверяется — считаем, что файла нет */
    }
    gaps.push({ file: relative, title: item.title, why: item.why })
  }
  return gaps
}
