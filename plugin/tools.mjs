/**
 * Семь инструментов Godot-слоя (ТЗ §4.2).
 *
 * ПОЧЕМУ БЕЗ `defineTool`: связанный бандл (link) не видит
 * `@deepseek-ai/dsh-tools` — та же причина, по которой нет `export const Config`.
 * `defineTool` только переводит DSL-схему в JSON Schema, а реестр принимает
 * готовый объект: `register` проверяет лишь `output.schema` и `output.render`.
 * Поэтому схемы объявлены как JSON Schema напрямую (поддерживаемое подмножество:
 * type/oneOf/properties/required/additionalProperties/items/enum/const).
 *
 * Правила канала запуска (ТЗ §4.5):
 *   • только `_console.exe` — обычный падает с 0xC0000005;
 *   • абсолютный путь к проекту — относительный даёт пустой вывод;
 *   • автолоад ставится и снимается автоматически.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  DEFAULT_PORT,
  fileSize,
  findEngine,
  installAutoload,
  isGodotProject,
  launchGame,
  probe,
  removeAutoload,
  resolveProjectPath,
  runExport,
  runHeadless,
  sendCommand,
  tail,
  waitForBridge,
} from './godot.mjs'

/** Запущенные игры: каталог проекта → состояние. */
const RUNNING = new Map()

/** Текстовая схема ответа: одна строка для модели. */
function textOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : String(value) }],
  }
}

/** Схема объекта с обязательными и необязательными строковыми полями. */
function objectSchema(properties, required = []) {
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  }
}

/**
 * Готовит проект к работе: проверяет каталог, находит движок.
 * Возвращает либо `{ ok: true, ... }`, либо `{ ok: false, error }`.
 */
function prepare(args, exec, cfg, root) {
  const projectPath = resolveProjectPath(args.project_path, exec, cfg.godot.projectPath)
  if (projectPath === null) {
    return {
      ok: false,
      error:
        'Не удалось определить проект: нужен абсолютный путь. ' +
        'Передайте project_path или задайте godot.projectPath в конфигурации.',
    }
  }
  if (!existsSync(projectPath)) {
    return { ok: false, error: `Каталог проекта не найден: ${projectPath}` }
  }
  if (!isGodotProject(projectPath)) {
    return { ok: false, error: `В каталоге нет project.godot: ${projectPath}` }
  }
  const engine = findEngine(cfg.godot.executable)
  if (engine === null) {
    return {
      ok: false,
      error:
        'Движок Godot не найден. Задайте godot.executable в конфигурации — ' +
        'нужен файл ..._console.exe, обычный падает с 0xC0000005.',
    }
  }
  return { ok: true, projectPath, engine, root }
}

/** Запись о запущенной игре для текущего проекта. */
function running(projectPath) {
  return RUNNING.get(projectPath) ?? null
}

/**
 * Регистрирует инструменты.
 *
 * @param scoped контекст с сервисом tools
 * @param cfg нормализованная конфигурация
 * @param log логгер
 * @param root каталог плагина (для GDScript-файлов)
 */
export function registerGodotTools(scoped, cfg, log, root) {
  const bridgeSource = join(root, 'godot', 'era_bridge.gd')
  const headlessScript = join(root, 'godot', 'era_headless.gd')

  // ── godot_check ────────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_check',
    description:
      'Проверить проект Godot без запуска игры: загружаются ли сцены и ресурсы, нет ли битых ссылок. ' +
      'Возвращает список проблем. Запускать после правок сцен и ресурсов.',
    parameters: objectSchema({
      project_path: {
        type: 'string',
        description: 'Абсолютный путь к каталогу с project.godot',
      },
    }),
    output: textOutput(),
    timeoutMs: 180000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      // Копируем скрипт проверки во временный файл проекта и убираем после.
      const tempScript = join(prepared.projectPath, 'era_headless_check.gd')
      const { readFileSync, writeFileSync, unlinkSync } = await import('node:fs')
      writeFileSync(tempScript, readFileSync(headlessScript, 'utf8'), 'utf8')
      try {
        const run = await runHeadless(prepared.engine, prepared.projectPath, {
          script: 'era_headless_check.gd',
          timeoutMs: 150000,
        })
        const marker = run.stdout.indexOf('ERA_RESULT:')
        if (marker === -1) {
          return [
            `Проверка не дала результата (код ${run.exitCode ?? '—'}).`,
            run.timedOut ? 'Превышено время: проект слишком долго грузится.' : '',
            tail(run.stderr || run.stdout),
          ]
            .filter((line) => line !== '')
            .join('\n')
        }
        const json = run.stdout.slice(marker + 'ERA_RESULT:'.length).split('\n')[0]
        const result = JSON.parse(json)
        const lines = [`Сцен: ${result.scenes}, ресурсов: ${result.resources}`]
        if (result.ok) {
          lines.push('Битых ссылок не найдено.')
        } else {
          lines.push(`Проблем: ${result.broken.length}`)
          for (const item of result.broken.slice(0, 30)) {
            lines.push(`  ${item.path}: ${item.error}`)
          }
          if (result.broken.length > 30) lines.push(`  … и ещё ${result.broken.length - 30}`)
        }
        return lines.join('\n')
      } finally {
        try {
          if (existsSync(tempScript)) unlinkSync(tempScript)
        } catch {
          /* временный файл не мешает работе */
        }
      }
    },
  })

  // ── godot_run ──────────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_run',
    description:
      'Запустить игру в окне и дождаться готовности моста взаимодействия. ' +
      'После запуска работают godot_screenshot, godot_eval и godot_stop. ' +
      'Автолоад ставится и снимается автоматически.',
    parameters: objectSchema({
      project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
      port: { type: 'integer', description: 'Порт взаимодействия, по умолчанию 9090' },
      scene: { type: 'string', description: 'Сцена для запуска, по умолчанию главная' },
    }),
    output: textOutput(),
    timeoutMs: 180000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const existing = running(prepared.projectPath)
      if (existing !== null && (await probe(existing.port, 800))) {
        return `Игра уже запущена на порту ${existing.port}. Используйте godot_stop, чтобы остановить.`
      }

      const port = typeof args.port === 'number' ? args.port : DEFAULT_PORT
      const state = installAutoload(prepared.projectPath, bridgeSource)

      try {
        const child = launchGame(prepared.engine, prepared.projectPath, port)
        RUNNING.set(prepared.projectPath, { port, pid: child.pid, autoload: state })

        const ready = await waitForBridge(port, 60000)
        if (!ready) {
          return [
            `Игра запущена (pid ${child.pid}), но мост на порту ${port} не ответил за 60 с.`,
            'Возможные причины: ошибка в автолоаде, игра упала при старте, порт занят.',
            'Проверьте вывод: godot_headless с --quit-after 120 покажет ошибки старта.',
          ].join('\n')
        }

        const ping = await sendCommand(port, { cmd: 'ping' }, 5000)
        return [
          `Игра запущена: pid ${child.pid}, порт ${port}`,
          ping.ok ? `Движок: ${ping.engine ?? 'версия неизвестна'}` : `Мост ответил: ${ping.error ?? 'без деталей'}`,
          'Доступны: godot_screenshot, godot_eval, godot_stop.',
        ].join('\n')
      } catch (error) {
        removeAutoload(state)
        RUNNING.delete(prepared.projectPath)
        return `Запуск не удался: ${error instanceof Error ? error.message : String(error)}`
      }
    },
  })

  // ── godot_screenshot ───────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_screenshot',
    description:
      'Снять кадр из запущенной игры и сохранить PNG. Возвращает путь — откройте его через read_image. ' +
      'Требует запущенной игры (godot_run).',
    parameters: objectSchema({
      project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
      output_path: { type: 'string', description: 'Куда сохранить PNG; по умолчанию рядом с проектом' },
      port: { type: 'integer', description: 'Порт взаимодействия, по умолчанию 9090' },
    }),
    output: textOutput(),
    timeoutMs: 60000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const state = running(prepared.projectPath)
      if (state === null) return 'Игра не запущена. Сначала godot_run.'

      const port = typeof args.port === 'number' ? args.port : state.port
      const outPath =
        typeof args.output_path === 'string' && args.output_path !== ''
          ? args.output_path
          : join(prepared.projectPath, '.dsh-gds-screenshot.png')
      mkdirSync(join(outPath, '..'), { recursive: true })

      const response = await sendCommand(port, { cmd: 'screenshot', path: outPath }, 30000)
      if (response.ok !== true) {
        // Скриншот отложенный: мост отвечает сразу, а файл появляется через кадр.
        if (response.deferred === true) {
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const size = fileSize(outPath)
            if (size !== null && size > 0) {
              return `Кадр сохранён: ${outPath} (${size} байт). Откройте через read_image.`
            }
            await new Promise((resolveWait) => setTimeout(resolveWait, 150))
          }
          return `Кадр запрошен, но файл не появился: ${outPath}`
        }
        return `Скриншот не удался: ${response.error ?? 'без причины'}`
      }

      const size = fileSize(outPath)
      return `Кадр сохранён: ${outPath} (${size ?? '?'} байт). Откройте через read_image.`
    },
  })

  // ── godot_eval ─────────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_eval',
    description:
      'Выполнить GDScript в запущенной игре и вернуть значение. Сначала пробует как выражение, ' +
      'затем как блок кода (доступен self — автолоад). Для проверки состояния сцены и правок на ходу.',
    parameters: objectSchema(
      {
        code: { type: 'string', description: 'Код GDScript: выражение или блок' },
        project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
        port: { type: 'integer', description: 'Порт взаимодействия, по умолчанию 9090' },
      },
      ['code'],
    ),
    output: textOutput(),
    timeoutMs: 60000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const state = running(prepared.projectPath)
      if (state === null) return 'Игра не запущена. Сначала godot_run.'

      const port = typeof args.port === 'number' ? args.port : state.port
      const response = await sendCommand(port, { cmd: 'eval', code: args.code }, 30000)
      if (response.ok !== true) return `Ошибка выполнения: ${response.error ?? 'без причины'}`
      const value = response.result === undefined ? null : response.result
      return `Результат (${response.kind ?? 'eval'}): ${JSON.stringify(value, null, 2)}`
    },
  })

  // ── godot_headless ─────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_headless',
    description:
      'Прогнать проект headless: смоук-тест, сцена или тестовый скрипт без окна. ' +
      'Возвращает код возврата и вывод. Для проверки логики и тестов.',
    parameters: objectSchema({
      project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
      script: { type: 'string', description: 'Скрипт относительно проекта, например tests/run.gd' },
      scene: { type: 'string', description: 'Сцена относительно проекта' },
      quit_after: { type: 'integer', description: 'Выйти после N кадров (для сцены без quit())' },
      timeout_ms: { type: 'integer', description: 'Предел времени, по умолчанию 120000' },
    }),
    output: textOutput(),
    timeoutMs: 600000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const run = await runHeadless(prepared.engine, prepared.projectPath, {
        script: typeof args.script === 'string' ? args.script : undefined,
        scene: typeof args.scene === 'string' ? args.scene : undefined,
        quitAfter: typeof args.quit_after === 'number' ? args.quit_after : undefined,
        timeoutMs: typeof args.timeout_ms === 'number' ? args.timeout_ms : 120000,
      })

      const lines = [
        `Код возврата: ${run.exitCode ?? '—'}${run.timedOut ? ' (превышено время, процесс остановлен)' : ''}`,
      ]
      if (run.stdout.trim() !== '') lines.push('', 'Вывод:', tail(run.stdout))
      if (run.stderr.trim() !== '') lines.push('', 'Ошибки:', tail(run.stderr))
      if (run.ok) lines.unshift('Прогон успешен.')
      return lines.join('\n')
    },
  })

  // ── godot_export ───────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_export',
    description:
      'Собрать проект под выкладку. Требует пресета экспорта в export_presets.cfg. ' +
      'Возвращает путь к файлу и его размер.',
    parameters: objectSchema(
      {
        preset_name: { type: 'string', description: 'Имя пресета из export_presets.cfg' },
        output_path: { type: 'string', description: 'Куда положить сборку' },
        project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
        debug: { type: 'boolean', description: 'Собрать debug-сборку вместо release' },
      },
      ['preset_name', 'output_path'],
    ),
    output: textOutput(),
    timeoutMs: 900000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const presetsFile = join(prepared.projectPath, 'export_presets.cfg')
      if (!existsSync(presetsFile)) {
        return `Нет export_presets.cfg в ${prepared.projectPath}: сначала настройте пресет экспорта.`
      }

      const run = await runExport(
        prepared.engine,
        prepared.projectPath,
        args.preset_name,
        args.output_path,
        args.debug === true,
      )

      const size = fileSize(args.output_path)
      const lines = []
      if (run.ok && size !== null) {
        lines.push(`Сборка готова: ${args.output_path} (${size} байт)`)
      } else {
        lines.push(`Сборка не удалась (код ${run.exitCode ?? '—'})`)
        if (run.timedOut) lines.push('Превышено время: экспорт остановлен.')
      }
      if (run.stdout.trim() !== '') lines.push('', 'Вывод:', tail(run.stdout, 2000))
      if (run.stderr.trim() !== '') lines.push('', 'Ошибки:', tail(run.stderr, 2000))
      return lines.join('\n')
    },
  })

  // ── godot_stop ─────────────────────────────────────────────────────────────
  scoped.tools.register({
    name: 'godot_stop',
    description:
      'Остановить запущенную игру и снять автолоад. Если игра уже не отвечает, освобождает состояние.',
    parameters: objectSchema({
      project_path: { type: 'string', description: 'Абсолютный путь к каталогу с project.godot' },
    }),
    output: textOutput(),
    timeoutMs: 30000,
    async execute(args, exec) {
      const prepared = prepare(args, exec, cfg, root)
      if (!prepared.ok) return prepared.error

      const state = running(prepared.projectPath)
      if (state === null) return 'Игра не запущена.'

      // Сначала просим игру выйти сама: так сохраняются данные и закрываются окна.
      const response = await sendCommand(state.port, { cmd: 'quit' }, 5000)
      let graceful = response.ok === true

      // Если не ответила — ждём и проверяем порт.
      if (!graceful) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 500))
        graceful = !(await probe(state.port, 800))
      }

      const cleaned = removeAutoload(state.autoload)
      RUNNING.delete(prepared.projectPath)

      const lines = [
        graceful ? 'Игра остановлена.' : 'Игра не ответила на quit: процесс мог остаться.',
        cleaned ? 'Автолоад снят, project.godot восстановлен.' : 'Автолоад не менялся.',
      ]
      if (!graceful) {
        lines.push(`Если процесс остался: остановите его вручную (pid ${state.pid ?? 'неизвестен'}).`)
      }
      return lines.join('\n')
    },
  })

  log.info('Godot-инструменты зарегистрированы: 7')
}

/** Снимает автолоады всех запущенных игр при выгрузке плагина. */
export function cleanupGodot() {
  for (const [, state] of RUNNING) {
    removeAutoload(state.autoload)
  }
  RUNNING.clear()
}

export { RUNNING, resolve }
