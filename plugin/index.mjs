/**
 * dsh-era — рабочая среда проекта для DeepSeek Harness.
 * ======================================================
 * Один Host-плагин, который заменяет DSGS и godot-bridge:
 * правила проекта в системном промте, маска инструментов, guards,
 * команды, свой Godot-слой, документация, спринт, асинхронный режим.
 *
 * ТЗ: docs/SPEC-dsh-era-plugin.md (v3, 2026-12-11).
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
 * Инициализация проекта — скилл `init` + tools/era-init.mjs: host-команда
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
 *   7 — команды: готово (3 команды; инициализация стала скиллом)
 *   8 — документация: сборка GDD, PDF, проверка расхождений: готово
 *   9 — Godot-слой: 7 инструментов, замена godot-bridge: готово
 *  10 — спринт, задачи, граф, блокеры: готово
 *  11 — асинхронный режим, отложенные решения: готово
 *  12 — память: журнал, STATE.md, план крупных задач: готово
 *  13 — контроль расхождений: 5 типов: готово
 *  14 — модели: роли, маршрутизация, локальный сервер: готово
 *  15 — /init: три ветки, сканирование при импорте: готово
 *  16 — страница настроек: 4 вкладки, живые флаги: готово
 *   остальные — не начаты
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from './config.mjs'
import { registerCommands } from './commands.mjs'
import { buildGuards, shellCommand } from './guards.mjs'
import { applyPending, effectiveGuards, effectiveLocalFirst, readLive, writeLive } from './live.mjs'
import { makeLogger } from './logger.mjs'
import { registerRoute } from './page.mjs'
import { registerSkills } from './skills.mjs'
import { stateFile } from './state.mjs'
import { cleanupGodot, registerGodotTools } from './tools.mjs'
import { makeCounter } from './usage.mjs'

export const name = 'dsh-era'

/** Версия для лога активации; дублирует package.json намеренно. */
const VERSION = '0.14.1'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Предел записей в журнале отказов guards. */
const JOURNAL_LIMIT = 200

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
  let skillsList = []

  // Каждый модуль изолирован: сбой одного не отменяет остальные.
  const mount = (label, run) => {
    try {
      run()
    } catch (error) {
      log.error(`модуль "${label}" не смонтирован: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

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
      const registered = registerSkills(scoped, log, join(ROOT, 'skills'))
      if (registered.length > 0) log.info(`скиллы зарегистрированы: ${registered.join(', ')}`)
      skillsList.length = 0
      skillsList.push(...registered)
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
    const guards = buildGuards(cfg, (key) => liveGuards()[key] === true)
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

  mount('page', () => {
    if (cfg.page.enabled !== true) {
      log.info('страница настроек выключена конфигурацией')
      return
    }
    ctx.inject(['webServer'], (scoped) => {
      const dispose = registerRoute(
        scoped,
        {
          // Каталог сессии нужен странице: план, блокеры, расхождения — всё
          // лежит в проекте. Берём из сессии лениво: при активации сессии
          // ещё нет.
          cwd: () => sessionCwd.value,
          cfg,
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
        },
        log,
      )
      if (dispose !== null) ctx.effect(() => dispose, 'dsh-era: маршрут страницы')
    })
  })

  // Каталог сессии нужен странице настроек: команды берут его из вызова сами.
  // Подписка включается только вместе со страницей — лишний слушатель на
  // agent/created никому не нужен, когда страница выключена.
  mount('session', () => {
    if (cfg.page.enabled !== true) return
    ctx.on(
      'agent/created',
      ({ agent }) => {
        try {
          const cwd = agent?.session?.header?.cwd
          if (typeof cwd === 'string' && cwd !== '') sessionCwd.value = cwd
        } catch {
          /* каталог не прочитан — страница скажет об этом сама */
        }
      },
      { global: true },
    )
  })

  log.info(`активирован v${VERSION}`)
}

export { buildGuards, normalizeConfig }
