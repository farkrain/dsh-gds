/**
 * dsh-gds — рабочая среда проекта для DeepSeek Harness.
 * ======================================================
 * Один Host-плагин, который заменяет DSGS и godot-bridge:
 * правила проекта в системном промте, маска инструментов, guards,
 * команды, свой Godot-слой, документация, спринт, асинхронный режим.
 *
 * ТЗ: `docs/SPEC-dsh-era-plugin.md` в проекте-заказчике (v3, 2026-12-11).
 * Файл лежит не в этом репозитории, а в рабочей папке проекта.
 * API DSH: docs/NOTES.md — типы проверены по исходникам 0.2.2-rc.3.
 *
 * Модули:
 *   config.mjs   значения по умолчанию и нормализация
 *   logger.mjs   консоль + файл state/plugin.log
 *   state.mjs    состояние вне пакета (иначе HMR перезагружает плагин)
 *   guards.mjs   машинные запреты и разбор команд
 *   skills.mjs   регистрация скиллов из skills/
 *   commands.mjs /gdd, /deploy, /session-close
 *   docs.mjs     фрагменты, сборка GDD, проверка расхождений
 *   pdf.mjs      печать PDF через Chromium
 *   godot.mjs    запуск движка, транспорт JSON поверх TCP, автолоад
 *   tools.mjs    семь Godot-инструментов
 *
 * Инициализация проекта — скилл `init` + tools/gds-init.mjs: host-команда
 * не видна в пустой сессии, а инициализация нужна именно там.
 *
 * Принципы:
 *  1. Плагин НИКОГДА не бросает при активации: сбой модуля логируется и
 *     отключает только этот модуль.
 *  2. Любое поведение переключается через config, а не правкой кода.
 *  3. Всё регистрируется внутри apply и принадлежит контексту плагина.
 *
 * ПОЧЕМУ НЕТ `export const Config`: связанный бандл (link) не видит
 * `@deepseek-ai/schemastery`, а загрузчик вызывает схему как функцию. Поэтому
 * схема не объявляется, а значения по умолчанию и проверка типов живут в
 * config.mjs. Так же решено в соседнем локальном бандле dsh-remote-gateway.
 *
 * Состояние по задачам §17 ТЗ:
 *   1 — скелет, конфигурация, установка: готово
 *   2 — типы ToolRestriction/ToolGuard: готово (docs/NOTES.md)
 *   3 — маска инструментов + учёт частоты: готово
 *   4 — секция правил: готово
 *   5 — guards G1–G6 + журнал: готово
 *   6 — скиллы: 2 из 5 (godot-workflow, init)
 *   7 — команды: 10, инициализация стала скиллом; /deploy и /session-close доделаны
 *   8 — документация: сборка GDD, PDF, проверка расхождений: готово
 *   9 — Godot-слой: 7 инструментов, замена godot-bridge: готово
 *  10 — спринт, задачи, граф, блокеры: готово
 *  11 — асинхронный режим, отложенные решения: готово
 *  12 — память: журнал, STATE.md, план крупных задач: готово
 *  13 — контроль расхождений: 5 типов: готово
 *  14 — модели: роли, маршрутизация, локальный сервер: готово
 *  15 — /init: три ветки, сканирование при импорте: готово
 *  16 — страница настроек: 4 вкладки, живые флаги: готово
 *  17 — preset era: состав агента без workflow и plugin_manager: готово
 *  18 — переезд в новую папку: служебное другого инструмента в архив: готово
 *  19 — откат: точечное снятие плагина с профиля: готово
 *   все 19 задач ТЗ закрыты
 *   остальные — не начаты
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from './config.mjs'
import { registerCommands } from './commands.mjs'
import { registerExecutorTool } from './executor.mjs'
import { buildGuards, shellCommand } from './guards.mjs'
import { LOCAL_PROVIDERS } from './models.mjs'
import { applyPending, effectiveGuards, effectiveLocalFirst, readLive, writeLive } from './live.mjs'
import { makeLogger } from './logger.mjs'
import { briefState, parseJournal, readPlan } from './memory.mjs'
import { checkDrift, readAllJournals, readIndexText } from './drift.mjs'
import { listFragments } from './docs.mjs'
import { readRoadmap } from './sprint.mjs'
import { registerRoute } from './page.mjs'
import { registerSkills } from './skills.mjs'
import { dshHome, stateFile } from './state.mjs'
import { cleanupGodot, registerGodotTools } from './tools.mjs'
import { makeCounter } from './usage.mjs'
import { parseYaml } from './yaml.mjs'

export const name = 'dsh-gds'

/** Версия для лога активации; дублирует package.json намеренно. */
const VERSION = '0.24.2'

/**
 * Идентификатор своего пресета.
 *
 * Нужен для проверки при активации: после обновления DSH пресет может
 * оказаться сломанным (переименовали пакет) и молча исчезнуть из списка.
 * Проверка называет причину в логе вместо тишины.
 */
const PRESET_ID = 'gds'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Предел записей в журнале отказов guards. */
const JOURNAL_LIMIT = 200

/**
 * Сессии, которые уже отдавали задачу локальной модели.
 *
 * ЗАЧЕМ. Запрет «код правит исполнитель» должен знать, была ли передача, а
 * не угадывать. Отметка ставится по факту: вызов `subagent` с локальным
 * провайдером. Только id сессии, без содержимого задач — память процесса,
 * на диск не пишется.
 *
 * Почему по сессии, а не глобально: у директора могут быть параллельные
 * сессии, и передача в одной не делает работу за другую.
 */
const delegatedSessions = new Set()

/** Каталог плагина: его правка директором запретом не считается. */
function isOwnPath(path) {
  const value = String(path ?? '')
  if (value === '') return false
  const normalized = value.replace(/\\/g, '/').toLowerCase()
  const root = ROOT.replace(/\\/g, '/').toLowerCase()
  return normalized === root || normalized.startsWith(`${root}/`)
}

/** Локальный ли провайдер по имени из аргументов вызова. */
function isLocalProviderName(provider) {
  return LOCAL_PROVIDERS.includes(String(provider ?? '').toLowerCase())
}

/**
 * Отмечает сессию, если вызов был передачей задачи исполнителю.
 *
 * Понимает две формы аргументов: раздельные `provider` и `model`, и одну
 * строку `provider/model` в поле `model`.
 */
export function noteDelegation(sessionId, args) {
  const id = String(sessionId ?? '')
  if (id === '') return
  const provider = typeof args?.provider === 'string' ? args.provider : ''
  const model = typeof args?.model === 'string' ? args.model : ''
  const fromModel = model.includes('/') ? model.slice(0, model.indexOf('/')) : ''
  if (isLocalProviderName(provider) || isLocalProviderName(fromModel)) delegatedSessions.add(id)
}

/**
 * Журнал срабатываний guards.
 *
 * Хранится в JSON рядом с плагином, чтобы страница настроек читала его без
 * обращения к живому процессу. Ошибки записи глотаются: журнал — наблюдение.
 */
function makeDenialJournal(file, log) {
  let entries = []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(parsed)) entries = parsed.slice(-JOURNAL_LIMIT)
  } catch {
    /* файла ещё нет — начинаем с пустого журнала */
  }

  function flush() {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`, 'utf8')
    } catch (error) {
      log.warn(`журнал guards не записан: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    add(entry) {
      entries.push(entry)
      if (entries.length > JOURNAL_LIMIT) entries = entries.slice(-JOURNAL_LIMIT)
      flush()
    },
    list() {
      return entries.slice()
    },
  }
}

/**
 * Читает ядро правил из пакета. null — файл недоступен или пуст: это не повод
 * падать, секция просто не монтируется.
 */
function readCoreText(relativePath, log) {
  try {
    const text = readFileSync(join(ROOT, relativePath), 'utf8').trim()
    if (text === '') {
      log.warn(`ядро правил пусто: ${relativePath}`)
      return null
    }
    return text
  } catch (error) {
    log.warn(
      `ядро правил не прочитано (${relativePath}): ${error instanceof Error ? error.message : String(error)}`,
    )
    return null
  }
}

/**
 * Применяет маску к контексту агента.
 *
 * restrict() бросает на неизвестном имени и перечисляет известные. Поэтому
 * сначала пробуем весь список, при отказе — по одному, чтобы одна опечатка
 * в конфиге не отменила всю маску.
 */
function applyRestriction(scoped, deny, log) {
  try {
    scoped.tools.restrict({ deny })
    return
  } catch (error) {
    log.warn(
      `маска целиком отклонена (${error instanceof Error ? error.message : String(error)}); ` +
        'применяю по одному',
    )
  }

  let applied = 0
  for (const toolName of deny) {
    try {
      scoped.tools.restrict({ deny: [toolName] })
      applied += 1
    } catch (error) {
      log.warn(
        `инструмент "${toolName}" не скрыт: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  log.info(`маска применена частично: ${applied} из ${deny.length}`)
}

/**
 * Читает список плагинов профиля: что включено, что выключено.
 *
 * Зачем с диска: вкладка «Возможности» показывает сторонние плагины и их
 * состояние. Угадывать по конфигурации нельзя — она может обещать то, что
 * не поднялось. Читаем тот же файл, который применяет загрузчик.
 *
 * Разбор настоящий, а не регулярками. Первая версия искала строки `id:` и
 * `enabled:` шаблонами и ошибалась на вложенных строках: `enabled` внутри
 * `config` другого плагина приписывался предыдущему. Один формат — один
 * способ читать; второй способ читать тот же файл и есть та самая
 * переинициализация, от которой избавляемся.
 *
 * Ошибки глотаются: страница настроек не должна падать из-за того, что
 * файл профиля недоступен.
 */
function readProfilePlugins() {
  try {
    const profiles = join(dshHome(), 'profiles')
    if (!existsSync(profiles)) return []

    for (const name of readdirSync(profiles)) {
      const file = join(profiles, name, 'cordis.patch.yml')
      if (!existsSync(file)) continue

      const rows = parseYaml(readFileSync(file, 'utf8'))
      if (!Array.isArray(rows)) return []

      const plugins = []
      for (const row of rows) {
        if (row === null || typeof row !== 'object') continue
        const id = typeof row.id === 'string' ? row.id : ''
        if (id === '') continue
        plugins.push({
          name: id,
          // Строка без `disabled: true` включена: так работает загрузчик.
          enabled: row.disabled !== true,
          note: typeof row.name === 'string' ? `${name}: ${row.name}` : name,
        })
      }
      // Одного профиля достаточно: остальные — его копии.
      return plugins
    }
    return []
  } catch {
    return []
  }
}

export function apply(ctx, config) {
  const log = makeLogger(ctx, ROOT)
  // Отложенные переключения накладываются до всего остального: если человек
  // выключил модуль на странице настроек, при следующем запуске он должен
  // прийтись уже выключенным, а не включиться и ждать ещё одной перезагрузки.
  const livePath = stateFile('live.json')
  let live = readLive(livePath)
  const cfg = applyPending(normalizeConfig(config), live)

  const liveGuards = () => {
    const merged = effectiveGuards(cfg, live)
    return merged
  }

  // Что реально смонтировано: страница «Возможности» показывает факт, а не
  // обещание конфигурации.
  const registered = { tools: [], skills: [], plugins: [] }
  const sessionCwd = { value: '' }
  let resolveSessionCwd = () => sessionCwd.value
  let listSessionCwds = () => (sessionCwd.value === '' ? [] : [sessionCwd.value])

  // Сторонние плагины профиля: вкладка «Возможности» показывает их состояние.
  // Список берётся из загрузчика, а не угадывается по конфигурации.
  registered.plugins = readProfilePlugins()

  // Каждый модуль изолирован: сбой одного не отменяет остальные.
  const mount = (label, run) => {
    try {
      run()
    } catch (error) {
      log.error(`модуль "${label}" не смонтирован: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Список пресетов у реестра агентов.
   *
   * Нужен странице «Модели»: пресет задаёт состав инструментов, то есть
   * влияет и на цену запроса, и на возможности агента. Реестр отдаёт
   * `broken`, когда пресет не смонтировался — сломанный пресет молча даёт
   * сессию без инструментов, и заметить это иначе негде.
   */
  let readPresets = async () => []
  mount('presets', () => {
    ctx.inject(['agentPresets'], (scoped) => {
      if (scoped.agentPresets === undefined || typeof scoped.agentPresets.list !== 'function') {
        log.info('реестр пресетов недоступен: состав агента не показывается')
        return
      }
      readPresets = async () => {
        try {
          const rows = await scoped.agentPresets.list()
          return rows.map((row) => ({
            id: row.id,
            name: row.name ?? row.id,
            description: row.description ?? '',
            order: row.order ?? 0,
            broken: row.broken === undefined ? '' : String(row.broken),
          }))
        } catch (error) {
          log.warn(`список пресетов не прочитан: ${error instanceof Error ? error.message : String(error)}`)
          return []
        }
      }
      log.info('реестр пресетов подключён')

      /**
       * Проверка своего пресета при активации.
       *
       * ЗАЧЕМ. Обновление DSH переименовало пакет `dsh-tool-office` в
       * `dsh-tool-document`. Пресет `era` ссылался на старое имя, DSH молча
       * пометил его `broken` — и человек увидел, что пресет «пропал». Ни
       * ошибки в логе, ни предупреждения в интерфейсе: сломано и тихо.
       *
       * Теперь при каждом запуске видно в логе: пресет на месте или сломан
       * и почему. Это единственное место, где проверка имеет смысл: в CI
       * DSH не установлен, а на машине человека — установлен.
       */
      void (async () => {
        try {
          const rows = await scoped.agentPresets.list()
          const mine = rows.find((row) => row.id === PRESET_ID)
          if (mine === undefined) {
            log.warn(
              `пресет «${PRESET_ID}» не найден в реестре: проверьте строку preset-gds в cordis.patch.yml бандла`,
            )
            return
          }
          if (mine.broken !== undefined && mine.broken !== '') {
            log.warn(`пресет «${PRESET_ID}» сломан: ${String(mine.broken)}`)
            return
          }
          log.info(`пресет «${PRESET_ID}» готов`)
        } catch (error) {
          log.warn(`пресет «${PRESET_ID}» не проверен: ${error instanceof Error ? error.message : String(error)}`)
        }
      })()
    })
  })

  mount('prompt', () => {
    if (!cfg.prompt.enabled) {
      log.info('модуль prompt выключен конфигурацией')
      return
    }
    const text = readCoreText(cfg.prompt.source, log)
    if (text === null) return

    if (text.length > cfg.prompt.maxChars) {
      log.warn(
        `ядро правил ${text.length} символов превышает maxChars=${cfg.prompt.maxChars}; ` +
          'секция не смонтирована, чтобы не раздувать контекст',
      )
      return
    }

    ctx.inject(['systemPrompt'], (scoped) => {
      scoped.systemPrompt.section({
        name: 'project:era',
        order: cfg.prompt.order,
        text,
      })
      log.info(`секция промта смонтирована: ${text.length} символов, order=${cfg.prompt.order}`)
    })
  })

  mount('skills', () => {
    if (!cfg.skills.enabled) {
      log.info('модуль skills выключен конфигурацией')
      return
    }
    ctx.inject(['skills'], (scoped) => {
      if (!scoped.skills || typeof scoped.skills.register !== 'function') {
        log.warn('сервис skills недоступен: скиллы не зарегистрированы')
        return
      }
      const names = registerSkills(scoped, log, join(ROOT, 'skills'))
      if (names.length > 0) log.info(`скиллы зарегистрированы: ${names.join(', ')}`)
      // Пишем в общий список, который читает страница «Возможности».
      // Раньше заполнялась отдельная переменная, и вкладка показывала
      // «скиллов нет» при двух зарегистрированных.
      registered.skills = names
    })
  })

  mount('commands', () => {
    if (!cfg.commands.enabled) {
      log.info('модуль commands выключен конфигурацией')
      return
    }
    ctx.inject(['commands'], (scoped) => {
      if (!scoped.commands || typeof scoped.commands.register !== 'function') {
        log.warn('сервис commands недоступен: команды не зарегистрированы')
        return
      }
      registerCommands(scoped, ctx, cfg, log, ROOT)
    })
  })

  mount('godot', () => {
    if (!cfg.godot.enabled) {
      log.info('модуль godot выключен конфигурацией')
      return
    }
    ctx.inject(['tools'], (scoped) => {
      if (!scoped.tools || typeof scoped.tools.register !== 'function') {
        log.warn('сервис tools недоступен: Godot-инструменты не зарегистрированы')
        return
      }
      registerGodotTools(scoped, cfg, log, ROOT)
      // Проверка и запуск исполнителя. Отдельно от Godot-слоя: это про
      // модели, а не про движок, и работает в проекте без Godot.
      try {
        registerExecutorTool(scoped, cfg, log)
      } catch (error) {
        log.warn(`инструмент executor_ready не зарегистрирован: ${error instanceof Error ? error.message : String(error)}`)
      }
    })

    // При выгрузке плагина автолоады надо снять: иначе в project.godot
    // останется строка, указывающая на удалённый скрипт, и проект не
    // запустится. ctx.on('dispose') — единственная точка, где это можно.
    ctx.on('dispose', () => {
      try {
        cleanupGodot()
      } catch {
        /* выгрузка не должна падать */
      }
    })

    registered.tools.push(
      'godot_check',
      'godot_run',
      'godot_screenshot',
      'godot_eval',
      'godot_headless',
      'godot_export',
      'godot_stop',
    )
  })

  // Учёт частоты: по дням на диск, чтобы вкладка «Возможности» показывала
  // числа за 30 дней, а не «за время жизни процесса». Сброс отложенный:
  // tools/result приходит на каждый вызов, писать файл каждый раз дорого.
  const counter = cfg.tools.trackUsage ? makeCounter(stateFile('usage.json')) : null
  mount('usage', () => {
    if (counter === null) return
    // tools/result отдаёт (exec, result) и фильтруется по scope агента.
    // global: true обязателен, иначе вызовы агентов не дойдут до слушателя.
    ctx.on(
      'tools/result',
      (exec) => {
        try {
          const toolName = exec && typeof exec === 'object' ? exec.name : undefined
          if (typeof toolName === 'string' && toolName !== '') counter.mark('tools', toolName)
        } catch {
          /* наблюдение не имеет права мешать */
        }
      },
      { global: true },
    )
    // Передача задачи исполнителю: отметка для запрета «код правит
    // исполнитель». Слушаем отдельно от счётчика: счётчик может быть
    // выключен флагом trackUsage, а защита должна работать всегда.
    ctx.on(
      'tools/result',
      (exec) => {
        try {
          const toolName = exec && typeof exec === 'object' ? exec.name : undefined
          if (toolName !== 'subagent' && toolName !== 'subagent_fork') return
          if (exec?.error !== undefined && exec?.error !== null) return
          const sessionId = exec?.agent !== undefined && exec?.agent !== null ? exec.agent.id : ''
          noteDelegation(sessionId, exec?.arguments)
        } catch {
          /* наблюдение не имеет права мешать */
        }
      },
      { global: true },
    )
    // Скиллы видны как обычные вызовы инструмента skill по имени. Отмечаем
    // и их: иначе частота скиллов всегда была бы нулевой.
    ctx.on(
      'tools/result',
      (exec) => {
        try {
          if (exec?.name !== 'skill') return
          const args = exec?.arguments ?? {}
          const skillName = typeof args.name === 'string' ? args.name : undefined
          if (skillName !== undefined && skillName !== '') counter.mark('skills', skillName)
        } catch {
          /* наблюдение не имеет права мешать */
        }
      },
      { global: true },
    )
    ctx.on('dispose', () => {
      try {
        counter.dispose()
      } catch {
        /* статистика не должна мешать выгрузке */
      }
    })
    log.info('учёт частоты включён (по дням, 30 дней)')
  })

  mount('tools', () => {
    if (!cfg.tools.enabled) {
      log.info('модуль tools выключен конфигурацией')
      return
    }
    if (cfg.tools.deny.length === 0) {
      log.info('модуль tools включён, но список deny пуст')
      return
    }

    // agent/created диспатчится через scope-носитель агента, поэтому слушатель
    // помечен global: маска должна применяться к каждому агенту.
    ctx.on(
      'agent/created',
      ({ agent }) => {
        try {
          const scoped = agent && agent.ctx ? agent.ctx : null
          if (!scoped || !scoped.tools || typeof scoped.tools.restrict !== 'function') {
            log.warn('agent.ctx.tools.restrict недоступен: маска не применена')
            return
          }
          applyRestriction(scoped, cfg.tools.deny, log)
        } catch (error) {
          log.error(
            `маска инструментов не применена: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      },
      { global: true },
    )

    log.info(`маска включена, скрыть: ${cfg.tools.deny.join(', ')}`)
  })

  mount('guards', () => {
    if (!cfg.guards.enabled) {
      log.info('модуль guards выключен конфигурацией')
      return
    }
    // Флаги читаются при каждом вызове: тумблер на странице «Правила»
    // должен менять поведение сразу, а не после перезагрузки.
    const guards = buildGuards(cfg, (key) => liveGuards()[key] === true, {
      isDelegated: (sessionId) => delegatedSessions.has(String(sessionId ?? '')),
      isOwnPath,
    })
    if (guards.length === 0) {
      log.info('модуль guards включён, но все запреты выключены')
      return
    }

    const journal = makeDenialJournal(stateFile('guard-denials.json'), log)

    ctx.inject(['tools'], (scoped) => {
      if (!scoped.tools || typeof scoped.tools.guard !== 'function') {
        log.warn('сервис tools недоступен: guards не зарегистрированы')
        return
      }
      for (const guard of guards) {
        scoped.tools.guard((exec) => {
          try {
            const reason = guard(exec)
            if (reason === undefined) return undefined
            // Отказ записывается с именем инструмента и началом команды —
            // достаточно, чтобы понять, что сработало, без содержимого файлов.
            const command = shellCommand(exec.arguments)
            journal.add({
              at: new Date().toISOString(),
              tool: typeof exec.name === 'string' ? exec.name : '',
              reason,
              detail: command.slice(0, 200),
            })
            return reason
          } catch {
            return undefined
          }
        })
      }
      log.info(`guards зарегистрированы: ${guards.length}`)
    })
  })

  // Маршрут страницы регистрируется ВСЕГДА, даже при `page.enabled: false`.
  //
  // Почему не по флагу: клиентская часть грузится вместе с плагином
  // (`dsh.client.immediately`), раздел «Проект» виден в настройках всегда.
  // Если маршрут при этом не зарегистрирован, человек видит страницу с
  // ошибкой «HTTP 404» и кнопкой «Повторить», которая не сработает никогда.
  // Выключенный флаг должен давать внятный ответ «выключено», а не пустоту.
  mount('page', () => {
    ctx.inject(['webServer'], (scoped) => {
      const dispose = registerRoute(
        scoped,
        {
          // Каталог сессии нужен странице: план, блокеры, расхождения — всё
          // лежит в проекте. Берём из сессии лениво: при активации сессии
          // ещё нет.
          cwd: () => resolveSessionCwd(),
          // Каталоги всех открытых сессий. Если их больше одного, страница
          // говорит, что показывает один проект, а не все.
          sessionCwds: () => listSessionCwds(),
          // Функция, а не объект: страница должна видеть конфигурацию на
          // момент запроса. Объект здесь уже приводил к «HTTP 400» на
          // каждом открытии — маршрут вызывал его как функцию.
          cfg: () => cfg,
          livePath,
          denialPath: stateFile('guard-denials.json'),
          registered: () => ({
            tools: registered.tools,
            skills: registered.skills,
            plugins: registered.plugins,
          }),
          // Текст ядра правил: вкладка «Правила» показывает предпросмотр и
          // счётчик символов — размер секции промта прямо влияет на цену.
          rulesText: () => {
            try {
              return readFileSync(join(ROOT, cfg.prompt.source), 'utf8')
            } catch {
              return ''
            }
          },
          // Состав агента: список пресетов у реестра. Он же сообщает, сломан
          // ли пресет при активации — это важнее самого списка, потому что
          // сломанный пресет молча даёт сессию без инструментов.
          presets: () => readPresets(),
        },
        log,
      )
      if (dispose !== null) ctx.effect(() => dispose, 'dsh-gds: маршрут страницы')
    })
  })

  // Каталог сессии нужен странице настроек: команды берут его из вызова сами.
  //
  // Событие `agent/created` — основной путь, но его недостаточно: плагин
  // активируется позже, чем создаётся уже открытая сессия, и для неё событие
  // никогда не придёт. Тогда страница читала бы каталог профиля вместо
  // проекта — и показывала бы «нет файла плана» на живом проекте.
  // Поэтому при запросе есть запасной путь: взять последнего агента.
  mount('session', () => {
    ctx.on(
      'agent/created',
      ({ agent }) => {
        try {
          const cwd = agent?.session?.header?.cwd
          if (typeof cwd === 'string' && cwd !== '') sessionCwd.value = cwd
        } catch {
          /* каталог не прочитан — попробуем при запросе */
        }
      },
      { global: true },
    )
    ctx.inject(['agents'], (scoped) => {
      if (scoped.agents === undefined || typeof scoped.agents.list !== 'function') return
      resolveSessionCwd = () => {
        // Каталог, пришедший событием `agent/created`, точнее любого
        // угадывания: это ровно та сессия, которую открыл человек.
        if (sessionCwd.value !== '') return sessionCwd.value
        try {
          const agents = scoped.agents.list()
          // Запасной путь: последний зарегистрированный агент.
          //
          // Раньше здесь результат записывался в `sessionCwd.value` — то есть
          // кешировался навсегда. На живой машине это дало неверный ответ:
          // плагин активировался при открытой сессии с одним каталогом,
          // кеш закрепил его, и страница показывала состояние чужого
          // проекта как текущего. Теперь кеша нет: при следующем запросе
          // ответ уточняется, а событие `agent/created` его перекрывает.
          for (let i = agents.length - 1; i >= 0; i -= 1) {
            const cwd = agents[i]?.session?.header?.cwd
            if (typeof cwd === 'string' && cwd !== '') return cwd
          }
        } catch {
          /* нет доступа — страница скажет, что каталог неизвестен */
        }
        return ''
      }
    })

    // Сколько разных каталогов открыто. Если больше одного, страница обязана
    // сказать: она показывает состояние одного проекта, а не всех.
    ctx.inject(['agents'], (scoped) => {
      if (scoped.agents === undefined || typeof scoped.agents.list !== 'function') return
      listSessionCwds = () => {
        const seen = new Set()
        try {
          for (const agent of scoped.agents.list()) {
            const cwd = agent?.session?.header?.cwd
            if (typeof cwd === 'string' && cwd !== '') seen.add(cwd)
          }
        } catch {
          /* нет доступа — считаем, что один */
        }
        return [...seen]
      }
    })
  })

  /**
   * Сводка `STATE.md` в промт — замена хука `session-start` из DSGS.
   *
   * Хук внедрял короткую сводку на старте сессии. Здесь то же самое, но
   * честнее: секция промта с текстом-функцией пересобирается на **каждом**
   * запросе, поэтому сводка не устаревает в длинной сессии, а отражает файл
   * на диске прямо сейчас.
   *
   * Почему не весь файл: `STATE.md` — до 4000 символов, ~2000 токенов на
   * каждый запрос. Сводка — ~350 символов. Разница между «знать, где мы» и
   * «платить за это шестую часть бюджета».
   *
   * Почему внутри `agent/created`: адрес проекта знает только агент, а
   * `AssembleContext` в DSH каталога не содержит.
   */
  mount('session-state', () => {
    if (!cfg.prompt.enabled) {
      log.info('модуль session-state выключен вместе с prompt')
      return
    }

    // Расхождения считаются один раз на сессию — как хук `state-drift`.
    // Считать их на каждом запросе незачем: за один ход они не меняются, а
    // чтение всех фрагментов документации стоит секунд на большом проекте.
    const sessionDrift = { line: '' }

    /** Пересчитывает расхождения и оставляет одну строку для промта. */
    const refreshDrift = (cwd) => {
      try {
        const docsRoot = join(cwd, cfg.docs.root)
        const sprintRead = readRoadmap(join(cwd, cfg.sprint.file))
        if (!sprintRead.ok) {
          sessionDrift.line = ''
          return
        }
        const docFragments = []
        for (const file of listFragments(docsRoot)) {
          try {
            docFragments.push({ file, text: readFileSync(join(docsRoot, file), 'utf8') })
          } catch {
            /* о непрочитанном фрагменте скажет проверка индекса */
          }
        }
        const journalRead = readAllJournals(join(cwd, cfg.memory.journal), parseJournal)
        const statePath = join(cwd, cfg.memory.state)
        const drift = checkDrift({
          plan: readPlan(join(cwd, cfg.memory.plan)),
          sprint: sprintRead.data,
          stateText: existsSync(statePath) ? readFileSync(statePath, 'utf8') : '',
          docsRoot,
          indexText: readIndexText(docsRoot) ?? '',
          listFragments: () => listFragments(docsRoot),
          projectRoot: cwd,
          docFragments,
          journalEntries: journalRead.entries,
          journalAvailable: journalRead.ok,
        })
        const errors = drift.errors ?? 0
        const warnings = drift.warnings ?? 0
        if (errors === 0 && warnings === 0) {
          sessionDrift.line = ''
        } else if (errors > 0) {
          sessionDrift.line = `Расхождения: ${errors} ошибок, ${warnings} предупреждений — подробности в /drift`
        } else {
          sessionDrift.line = `Расхождения: ${warnings} предупреждений — подробности в /drift`
        }
      } catch {
        sessionDrift.line = ''
      }
    }

    ctx.on(
      'agent/created',
      ({ agent }) => {
        try {
          const cwd = agent?.session?.header?.cwd
          if (typeof cwd !== 'string' || cwd === '') return
          const scoped = agent.ctx
          if (!scoped || !scoped.systemPrompt || typeof scoped.systemPrompt.section !== 'function') {
            log.warn('agent.ctx.systemPrompt недоступен: сводка STATE.md не смонтирована')
            return
          }

          refreshDrift(cwd)
          const statePath = join(cwd, cfg.memory.state)

          scoped.systemPrompt.section({
            name: 'project:era-state',
            // После ядра правил (560), до остального: это подсказка о
            // состоянии, а не правило.
            order: cfg.prompt.order + 10,
            text: () => {
              try {
                const lines = existsSync(statePath)
                  ? briefState(readFileSync(statePath, 'utf8'))
                  : []
                if (sessionDrift.line !== '') lines.push(sessionDrift.line)
                if (lines.length === 0) return ''
                return [
                  '# Где мы сейчас (сводка STATE.md)',
                  '',
                  ...lines,
                  '',
                  'Полная страница — `STATE.md`. Читай её, когда нужен контекст;',
                  'эта сводка только чтобы не начинать с нуля.',
                ].join('\n')
              } catch {
                // Сводка — удобство, а не условие работы: сбой чтения не
                // должен ломать запрос.
                return ''
              }
            },
          })
        } catch (error) {
          log.warn(`сводка STATE.md не смонтирована: ${error instanceof Error ? error.message : String(error)}`)
        }
      },
      { global: true },
    )
  })

  /**
   * Записывает свой путь — чтобы скиллы находили скрипты при любой установке.
   *
   * ПОЧЕМУ НЕ АБСОЛЮТНЫЙ ПУТЬ В СКИЛЛЕ. Скиллы — markdown с готовыми
   * командами. Зашитый `E:\dsh-gds\tools\gds-init.mjs` работает только у того,
   * кто поставил плагин именно туда: клонировал в другое место — скилл зовёт
   * несуществующий файл, и это выясняется в момент, когда человек уже
   * рассчитывает на результат.
   *
   * Плагин знает свой каталог из `import.meta.url`. Он записывает его один раз
   * при активации, а скилл читает строку. Одна точка правды вместо одиннадцати
   * копий пути.
   */
  mount('home', () => {
    try {
      writeFileSync(stateFile('home.txt'), `${ROOT}\n`, 'utf8')
      log.info(`путь к скриптам записан: ${ROOT}`)
    } catch (error) {
      // Без этого файла скиллы не найдут скрипты, но сама работа продолжится.
      log.warn(`путь к скриптам не записан: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  log.info(`активирован v${VERSION}`)
}

export { buildGuards, normalizeConfig }
