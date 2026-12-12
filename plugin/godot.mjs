/**
 * Godot-слой: запуск движка, живое взаимодействие, статические проверки.
 *
 * Устройство (ТЗ §4.3):
 *   DSH-сторона — этот файл: запуск процессов, транспорт, поиск движка;
 *   автолоад `godot/era_bridge.gd` — живое взаимодействие внутри игры;
 *   `godot/era_headless.gd` — статические операции без запуска игры.
 *
 * Транспорт — JSON построчно поверх TCP (ТЗ §4.4). Сделан самостоятельным,
 * чтобы позже выставить его через MCP без переделки: команда и ответ не знают
 * ничего о DSH.
 *
 * Почему `_console.exe`: обычный `godot.exe` на Windows падает с
 * `0xC0000005` при запуске из дочернего процесса. Это проверено практикой
 * и записано в правилах проекта.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { dirname, join, normalize } from 'node:path'

/** Порт живого взаимодействия по умолчанию. */
export const DEFAULT_PORT = 9090

/** Сколько ждать ответа игры на команду. */
const RESPONSE_TIMEOUT_MS = 30000

/** Где искать движок, если путь не задан в конфигурации. */
const ENGINE_CANDIDATES = [
  'E:\\Godot\\Godot_v4.7.2-stable_win64_console.exe',
  'C:\\Godot\\Godot_v4.7.2-stable_win64_console.exe',
]

/**
 * Находит исполняемый файл движка.
 *
 * Порядок: конфигурация → известные пути → PATH. Возвращает `null`, если
 * ничего не найдено: вызывающий инструмент обязан сказать это прямо, а не
 * падать с невнятной ошибкой.
 */
export function findEngine(configured) {
  if (typeof configured === 'string' && configured !== '' && existsSync(configured)) {
    return configured
  }
  for (const candidate of ENGINE_CANDIDATES) {
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      /* недоступный путь — пробуем следующий */
    }
  }
  return null
}

/** Абсолютный ли путь (Windows или POSIX). */
export function isAbsolutePath(value) {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

/**
 * Рабочий каталог проекта: аргумент → каталог сессии → текущий.
 * Возвращает `null`, если каталог не абсолютный: относительный путь даёт
 * пустой вывод (правило проекта).
 */
export function resolveProjectPath(explicit, invocation, configured) {
  const candidate =
    (typeof explicit === 'string' && explicit !== '' ? explicit : '') ||
    (typeof configured === 'string' && configured !== '' ? configured : '') ||
    sessionCwd(invocation) ||
    ''
  if (candidate === '') return null
  if (!isAbsolutePath(candidate)) return null
  // `normalize`, а не `resolve`: путь уже абсолютный, привязывать его к
  // текущему каталогу процесса не нужно. На другой платформе `resolve` его
  // портит — `E:\Проект` на Linux превращается в `/cwd/E:\Проект`, и
  // инструмент ищет проект там, где его нет. `normalize` только приводит
  // разделители и убирает `.`/`..`.
  return normalize(candidate)
}

/** Каталог сессии из вызова инструмента. */
export function sessionCwd(invocation) {
  const agent = invocation && invocation.agent ? invocation.agent : null
  const header = agent && agent.session && agent.session.header ? agent.session.header : null
  const cwd = header && typeof header.cwd === 'string' ? header.cwd.trim() : ''
  return cwd === '' ? null : cwd
}

/** Есть ли в каталоге проект Godot. */
export function isGodotProject(dir) {
  try {
    return existsSync(join(dir, 'project.godot'))
  } catch {
    return false
  }
}

/**
 * Поднимает автолоад в project.godot.
 *
 * Копирует `era_bridge.gd` в проект и дописывает строку в `[autoload]`.
 * Исходный `project.godot` сохраняется рядом: если игра упадёт, настройки
 * можно вернуть, а не восстанавливать руками.
 *
 * Возвращает объект с путями и признаком «уже стоял», чтобы снятие знало,
 * что именно откатывать.
 */
export function installAutoload(projectDir, bridgeSource) {
  const projectFile = join(projectDir, 'project.godot')
  const scriptPath = join(projectDir, 'era_bridge.gd')
  const backupPath = join(projectDir, '.dsh-gds-project.godot.bak')

  const original = readFileSync(projectFile, 'utf8')
  writeFileSync(scriptPath, readFileSync(bridgeSource, 'utf8'), 'utf8')

  // Уже стоит — не трогаем файл проекта, только возвращаем признак.
  if (/^\s*EraBridge\s*=/m.test(original)) {
    return { projectFile, scriptPath, backupPath, installed: false, original: null }
  }

  writeFileSync(backupPath, original, 'utf8')
  const line = 'EraBridge="*res://era_bridge.gd"'
  let updated
  const autoloadMatch = original.match(/^\[autoload\][^\n]*\n/m)
  if (autoloadMatch !== null) {
    // Дописываем в конец секции, а не сразу после заголовка: чужой порядок
    // автолоадов сохраняется, а наш оказывается последним — так файл читается
    // предсказуемо и чужие строки не сдвигаются.
    const start = autoloadMatch.index + autoloadMatch[0].length
    const rest = original.slice(start)
    const nextSection = rest.search(/^\[/m)
    const insertAt = nextSection === -1 ? original.length : start + nextSection
    const before = original.slice(0, insertAt)
    const after = original.slice(insertAt)
    const needsNewline = before.endsWith('\n') ? '' : '\n'
    updated = `${before}${needsNewline}${line}\n\n${after}`.replace(/\n{3,}/g, '\n\n')
  } else {
    const suffix = original.endsWith('\n') ? '' : '\n'
    updated = `${original}${suffix}\n[autoload]\n\n${line}\n`
  }
  writeFileSync(projectFile, updated, 'utf8')
  return { projectFile, scriptPath, backupPath, installed: true, original }
}

/**
 * Снимает автолоад: возвращает `project.godot` из копии и убирает скрипт.
 * Если копии нет (автолоад стоял до нас), ничего не меняет.
 */
export function removeAutoload(state) {
  if (!state || !state.installed) return false
  try {
    if (existsSync(state.backupPath)) {
      writeFileSync(state.projectFile, readFileSync(state.backupPath, 'utf8'), 'utf8')
      unlinkSync(state.backupPath)
    }
    if (existsSync(state.scriptPath)) unlinkSync(state.scriptPath)
    return true
  } catch {
    return false
  }
}

/**
 * Запускает игру. Возвращает дескриптор процесса.
 *
 * `detached` и `stdio: ignore` намеренно: игра живёт дольше вызова
 * инструмента, а её вывод не нужен — взаимодействие идёт через TCP.
 */
export function launchGame(engine, projectDir, port) {
  const child = spawn(
    engine,
    ['--path', projectDir, '--', `--era-bridge-port=${port}`],
    { cwd: projectDir, detached: true, stdio: 'ignore', windowsHide: true },
  )
  child.unref()
  return child
}

/** Ждёт, пока игра начнёт отвечать на порту. */
export async function waitForBridge(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const alive = await probe(port, 1500)
    if (alive) return true
    await sleep(500)
  }
  return false
}

/** Одиночная проверка: отвечает ли игра. */
export function probe(port, timeoutMs = 1500) {
  return new Promise((resolveProbe) => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      socket.destroy()
      resolveProbe(value)
    }
    socket.setTimeout(timeoutMs)
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ cmd: 'ping' })}\n`)
    })
    socket.on('data', () => finish(true))
    socket.on('error', () => finish(false))
    socket.on('timeout', () => finish(false))
  })
}

/**
 * Отправляет одну команду в запущенную игру и ждёт ответ.
 *
 * Протокол: одна строка JSON в каждую сторону, разделитель — перевод строки.
 * Ответ обязан содержать `ok`; всё остальное — данные команды.
 */
export function sendCommand(port, payload, timeoutMs = RESPONSE_TIMEOUT_MS) {
  return new Promise((resolveCommand) => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    let buffer = ''
    let done = false

    const finish = (value) => {
      if (done) return
      done = true
      socket.destroy()
      resolveCommand(value)
    }

    socket.setTimeout(timeoutMs)
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const index = buffer.indexOf('\n')
      if (index === -1) return
      const line = buffer.slice(0, index).trim()
      if (line === '') return
      try {
        finish(JSON.parse(line))
      } catch (error) {
        finish({ ok: false, error: `ответ не разобран: ${error instanceof Error ? error.message : String(error)}` })
      }
    })
    socket.on('error', (error) => {
      finish({ ok: false, error: `игра не отвечает: ${error.message}` })
    })
    socket.on('timeout', () => {
      finish({ ok: false, error: `игра не ответила за ${Math.round(timeoutMs / 1000)} с` })
    })
  })
}

/**
 * Запускает Godot в headless-режиме и ждёт завершения.
 *
 * Возвращает код, вывод и признак превышения времени. Процесс убивается,
 * если не уложился: headless-сцена без `quit()` иначе висит вечно.
 */
export function runHeadless(engine, projectDir, options = {}) {
  const args = ['--headless', '--path', projectDir]
  if (options.script) args.push('--script', options.script)
  if (options.scene) args.push(options.scene)
  if (typeof options.quitAfter === 'number') args.push('--quit-after', String(options.quitAfter))
  const timeoutMs = options.timeoutMs ?? 120000

  return new Promise((resolveRun) => {
    const child = spawn(engine, args, {
      cwd: projectDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        /* процесс уже завершился */
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ ok: false, exitCode: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ ok: code === 0 && !timedOut, exitCode: code, stdout, stderr, timedOut })
    })
  })
}

/** Запускает экспорт и ждёт завершения. */
export function runExport(engine, projectDir, preset, outputPath, debug, timeoutMs = 600000) {
  const args = ['--headless', '--path', projectDir]
  args.push(debug ? '--export-debug' : '--export-release')
  args.push(preset, outputPath)

  return new Promise((resolveExport) => {
    const child = spawn(engine, args, {
      cwd: projectDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        /* процесс уже завершился */
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveExport({ ok: false, exitCode: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveExport({ ok: code === 0 && !timedOut, exitCode: code, stdout, stderr, timedOut })
    })
  })
}

/** Обрезает длинный вывод до читаемого хвоста. */
export function tail(text, limit = 4000) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.length <= limit) return value
  return `…${value.slice(-limit)}`
}

/** Размер файла или null. */
export function fileSize(path) {
  try {
    return statSync(path).size
  } catch {
    return null
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

export { createServer, dirname, readFileSync, writeFileSync, existsSync }
