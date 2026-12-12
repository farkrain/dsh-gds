/**
 * Тесты плагина: активация, конфигурация, guards, маска инструментов.
 *
 * Запуск: node tests/smoke.mjs
 * Ничего не устанавливает и не трогает профиль — только подменяет контекст.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, buildGuards, name, normalizeConfig } from '../plugin/index.mjs'
import { stateFile } from '../plugin/state.mjs'

// Тесты вызывают apply() десятки раз с поддельными контекстами. Без этого
// их активации попадали в боевой журнал плагина и мешали разбору настоящей
// активации. Переменная читается при каждой записи, поэтому ставим её здесь.
process.env.DSH_ERA_LOG = 'off'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let failures = 0
let passed = 0
function check(label, run) {
  try {
    run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Минимальный контекст: журнал в память, inject и on запоминаются. */
function makeCtx() {
  const lines = []
  const sections = []
  const handlers = new Map()
  const optionsByEvent = new Map()
  const ctx = {
    logger: {
      info: (m) => lines.push(['info', m]),
      warn: (m) => lines.push(['warn', m]),
      error: (m) => lines.push(['error', m]),
      debug: (m) => lines.push(['debug', m]),
    },
    inject(services, factory) {
      const scope = { systemPrompt: { section: (s) => sections.push(s) } }
      if (services.includes('tools')) {
        scope.tools = {
          guard: (fn) => {
            scope.guards = scope.guards ?? []
            scope.guards.push(fn)
            return () => {}
          },
        }
        ctx.toolScope = scope
      }
      if (services.includes('skills')) {
        scope.skills = {
          register: (skill) => {
            ctx.registeredSkills = ctx.registeredSkills ?? []
            ctx.registeredSkills.push(skill)
            return () => {}
          },
        }
      }
      factory(scope)
    },
    on(event, handler, options) {
      // На одно событие может быть несколько слушателей: маска инструментов и
      // запоминание каталога сессии обе подписаны на agent/created. Один
      // обработчик на событие второй бы затирал — и тест «проверял» бы не то.
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      optionsByEvent.set(event, options)
    },
    emit(event, payload) {
      const list = handlers.get(event) ?? []
      for (const handler of list) handler(payload)
    },
    has(event) {
      return handlers.has(event)
    },
    options(event) {
      return optionsByEvent.get(event)
    },
    lines,
    sections,
    handlers,
  }
  return ctx
}

/** Контекст агента, который запоминает вызовы restrict. */
function makeAgentCtx(knownTools) {
  const calls = []
  const ctx = {
    tools: {
      restrict(filter) {
        calls.push(filter)
        const names = [...(filter.allow ?? []), ...(filter.deny ?? [])]
        for (const toolName of names) {
          if (toolName === 'run_code') throw new Error('reserved transport')
          if (!knownTools.includes(toolName)) {
            throw new Error(`names unknown global tool "${toolName}"; known: ${knownTools.join(', ')}`)
          }
        }
        return () => {}
      },
    },
  }
  return { ctx, calls }
}

// ── базовое ──────────────────────────────────────────────────────────────────

check('имя плагина', () => assert.equal(name, 'dsh-era'))

check('пустой конфиг: ничего не монтируется и нет ошибок', () => {
  const ctx = makeCtx()
  apply(ctx, {})
  assert.equal(ctx.sections.length, 0)
  assert.equal(ctx.lines.filter(([level]) => level === 'error').length, 0)
})

check('конфиг не передан вовсе', () => {
  const ctx = makeCtx()
  apply(ctx)
  assert.equal(ctx.sections.length, 0)
})

check('мусор вместо конфига не роняет плагин', () => {
  const ctx = makeCtx()
  apply(ctx, 'не объект')
  apply(ctx, null)
  apply(ctx, ['массив'])
  assert.equal(ctx.sections.length, 0)
})

check('версия попадает в лог активации', () => {
  const ctx = makeCtx()
  apply(ctx, {})
  assert.ok(ctx.lines.some(([, m]) => m.includes('dsh-era') && /v\d+\.\d+\.\d+/.test(m)))
})

// ── промт ────────────────────────────────────────────────────────────────────

check('prompt.enabled: секция монтируется с текстом из rules/core.md', () => {
  const ctx = makeCtx()
  apply(ctx, { prompt: { enabled: true } })
  assert.equal(ctx.sections.length, 1)
  const [section] = ctx.sections
  assert.equal(section.name, 'project:era')
  assert.equal(section.order, 560)
  assert.ok(section.text.length > 100)
})

check('prompt.maxChars меньше текста: секция не монтируется, есть предупреждение', () => {
  const ctx = makeCtx()
  apply(ctx, { prompt: { enabled: true, maxChars: 10 } })
  assert.equal(ctx.sections.length, 0)
  assert.ok(ctx.lines.some(([level, m]) => level === 'warn' && m.includes('maxChars')))
})

check('prompt.source не существует: warn, без исключения', () => {
  const ctx = makeCtx()
  apply(ctx, { prompt: { enabled: true, source: 'rules/нет-такого.md' } })
  assert.equal(ctx.sections.length, 0)
  assert.ok(ctx.lines.some(([level, m]) => level === 'warn' && m.includes('не прочитано')))
})

check('prompt.order переопределяется', () => {
  const ctx = makeCtx()
  apply(ctx, { prompt: { enabled: true, order: 700 } })
  assert.equal(ctx.sections[0].order, 700)
})

check('сбой systemPrompt не отменяет логирование и не бросает', () => {
  const ctx = makeCtx()
  ctx.inject = () => {
    throw new Error('сервис недоступен')
  }
  apply(ctx, { prompt: { enabled: true } })
  assert.ok(ctx.lines.some(([level]) => level === 'error'))
})

// ── скиллы ───────────────────────────────────────────────────────────────────

check('skills.enabled: скилл godot-workflow зарегистрирован', () => {
  const ctx = makeCtx()
  apply(ctx, { skills: { enabled: true } })
  assert.ok(ctx.registeredSkills && ctx.registeredSkills.length >= 1)
  const skill = ctx.registeredSkills.find((s) => s.name === 'godot-workflow')
  assert.ok(skill, 'ожидался скилл godot-workflow')
  assert.ok(skill.description.length > 40)
  assert.ok(skill.content.length > 500)
  assert.equal(skill.invocation.modelInvocable, true)
  assert.equal(skill.source, 'bundled')
})

check('skills.enabled: скилл не содержит китайских иероглифов', () => {
  const ctx = makeCtx()
  apply(ctx, { skills: { enabled: true } })
  for (const skill of ctx.registeredSkills) {
    assert.ok(
      !/[\u4e00-\u9fff]/.test(skill.content),
      `в скилле ${skill.name} остался китайский текст`,
    )
    assert.ok(
      !/\/home\/atlaslinux/.test(skill.content),
      `в скилле ${skill.name} остался путь чужой машины`,
    )
  }
})

check('skills.enabled: false ничего не регистрирует', () => {
  const ctx = makeCtx()
  apply(ctx, { skills: { enabled: false } })
  assert.equal(ctx.registeredSkills, undefined)
})

// ── маска инструментов ───────────────────────────────────────────────────────

check('маска: agent/created применяет deny к контексту агента', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, deny: ['workflow', 'mcp_probe'] } })
  assert.ok(ctx.has('agent/created'))

  const agent = makeAgentCtx(['workflow', 'mcp_probe', 'pwsh'])
  ctx.emit('agent/created', { agent: { ctx: agent.ctx } })
  assert.equal(agent.calls.length, 1)
  assert.deepEqual(agent.calls[0], { deny: ['workflow', 'mcp_probe'] })
})

check('маска: run_code вычищается из deny ещё в конфиге', () => {
  const cfg = normalizeConfig({ tools: { enabled: true, deny: ['run_code', 'workflow'] } })
  assert.deepEqual(cfg.tools.deny, ['workflow'])
})

check('маска: опечатка в имени не отменяет остальные запреты', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, deny: ['workflow', 'опечатка'] } })
  const agent = makeAgentCtx(['workflow', 'pwsh'])
  ctx.emit('agent/created', { agent: { ctx: agent.ctx } })
  // первый вызов — весь список, падает; второй — по одному, workflow применён
  assert.ok(agent.calls.length >= 2)
  assert.ok(agent.calls.some((c) => c.deny && c.deny.length === 1 && c.deny[0] === 'workflow'))
  assert.ok(ctx.lines.some(([level, m]) => level === 'warn' && m.includes('не скрыт')))
})

check('маска: пустой deny ничего не скрывает', () => {
  // Слушатель agent/created регистрируется всегда: на него же подписано
  // запоминание каталога сессии для страницы настроек. Проверяем не наличие
  // слушателя, а отсутствие вызовов restrict — прятать нечего.
  const ctx = makeCtx()
  const { ctx: agentCtx, calls } = makeAgentCtx(['read', 'write', 'workflow'])
  apply(ctx, { tools: { enabled: true, deny: [] } })
  ctx.emit('agent/created', { agent: { ctx: agentCtx } })
  assert.equal(calls.length, 0, 'при пустом deny restrict вызываться не должен')
})

check('маска: отсутствие agent.ctx не роняет обработчик', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, deny: ['workflow'] } })
  ctx.emit('agent/created', { agent: {} })
  assert.ok(ctx.lines.some(([level, m]) => level === 'warn' && m.includes('restrict недоступен')))
})

check('маска: слушатель agent/created глобальный (иначе суб-агенты не маскируются)', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, deny: ['workflow'] } })
  assert.deepEqual(ctx.options('agent/created'), { global: true })
})

check('учёт частоты: слушатель tools/result глобальный и считает по exec.name', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, trackUsage: true, deny: [] } })
  assert.deepEqual(ctx.options('tools/result'), { global: true })
  ctx.emit('tools/result', { name: 'pwsh' })
  ctx.emit('tools/result', { name: 'pwsh' })
  ctx.emit('tools/result', null)
  assert.ok(ctx.lines.some(([, m]) => m.includes('учёт частоты включён')))
})

check('учёт частоты выключен при trackUsage: false', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: true, trackUsage: false, deny: [] } })
  assert.equal(ctx.has('tools/result'), false)
})

// ── guards ───────────────────────────────────────────────────────────────────

const guardCfg = normalizeConfig({ guards: { enabled: true } })

function runGuards(exec) {
  for (const guard of buildGuards(guardCfg, { warn: () => {}, info: () => {} })) {
    const reason = guard(exec)
    if (reason !== undefined) return reason
  }
  return undefined
}

check('G1: godot через pwsh отклоняется', () => {
  const reason = runGuards({ name: 'pwsh', arguments: { command: 'godot --headless --path src' } })
  assert.ok(reason && reason.includes('signal 11'))
})

check('G1: обычный pwsh проходит', () => {
  assert.equal(runGuards({ name: 'pwsh', arguments: { command: 'node tools/check-state.mjs' } }), undefined)
})

check('G1: git-команда со словом godot в пути не блокируется', () => {
  assert.equal(runGuards({ name: 'pwsh', arguments: { command: 'git status E:/GodotProject' } }), undefined)
})

check('G1: сообщение коммита со словом godot не блокируется', () => {
  const reason = runGuards({
    name: 'pwsh',
    arguments: { command: 'git commit -m "fix: godot слой и маска инструментов"' },
  })
  assert.equal(reason, undefined)
})

check('G1: упоминание godot в аргументе не блокируется', () => {
  assert.equal(
    runGuards({ name: 'pwsh', arguments: { command: 'node tools/check.mjs --name godot_run' } }),
    undefined,
  )
})

check('G1: полный путь к exe блокируется', () => {
  const reason = runGuards({
    name: 'pwsh',
    arguments: { command: '& "E:\\Godot\\Godot_v4.7.2-stable_win64_console.exe" --headless' },
  })
  assert.ok(reason && reason.includes('signal 11'))
})

check('G1: Start-Process godot блокируется', () => {
  const reason = runGuards({
    name: 'pwsh',
    arguments: { command: 'Start-Process godot.exe -ArgumentList "--headless"' },
  })
  assert.ok(reason && reason.includes('signal 11'))
})

check('G1: godot во второй команде цепочки блокируется', () => {
  const reason = runGuards({ name: 'pwsh', arguments: { command: 'cd src; godot --headless' } })
  assert.ok(reason && reason.includes('signal 11'))
})

check('G2: относительный project_path отклоняется', () => {
  const reason = runGuards({ name: 'godot_run_project', arguments: { project_path: 'src' } })
  assert.ok(reason && reason.includes('абсолютный'))
})

check('G2: абсолютный project_path проходит', () => {
  assert.equal(
    runGuards({ name: 'godot_run_project', arguments: { project_path: 'E:\\Era_of_the_Rift\\src' } }),
    undefined,
  )
})

check('G2: без project_path проходит', () => {
  assert.equal(runGuards({ name: 'godot_run_project', arguments: {} }), undefined)
})

check('G3: git push отклоняется', () => {
  const reason = runGuards({ name: 'pwsh', arguments: { command: 'git push origin main' } })
  assert.ok(reason && reason.includes('разрешения'))
})

check('G3: git status проходит', () => {
  assert.equal(runGuards({ name: 'pwsh', arguments: { command: 'git status' } }), undefined)
})

check('G3: git commit со словом push в сообщении проходит', () => {
  assert.equal(
    runGuards({ name: 'pwsh', arguments: { command: 'git commit -m "fix: git push guard"' } }),
    undefined,
  )
})

check('G3: git push во второй команде цепочки блокируется', () => {
  const reason = runGuards({ name: 'pwsh', arguments: { command: 'git add -A && git push' } })
  assert.ok(reason && reason.includes('разрешения'))
})

check('G4: Migrate на era_alpha отклоняется', () => {
  const reason = runGuards({
    name: 'pwsh',
    arguments: { command: 'psql era_alpha -c "go run ./cmd/migrate"' },
  })
  assert.ok(reason && reason.includes('era_test'))
})

check('G4: Migrate на era_test проходит', () => {
  assert.equal(
    runGuards({ name: 'pwsh', arguments: { command: 'psql era_test -c "migrate"' } }),
    undefined,
  )
})

check('G5: dsgs-init отклоняется', () => {
  const reason = runGuards({ name: 'pwsh', arguments: { command: 'pwsh -File dsgs-init.ps1' } })
  assert.ok(reason && reason.includes('dsh-era'))
})

check('G6: запись в .archive отклоняется', () => {
  const reason = runGuards({ name: 'edit', arguments: { file_path: 'E:\\p\\.archive\\old.md' } })
  assert.ok(reason && reason.includes('Архив'))
})

check('G6: обычная запись проходит', () => {
  assert.equal(runGuards({ name: 'edit', arguments: { file_path: 'E:\\p\\docs\\a.md' } }), undefined)
})

check('guard не бросает на странных аргументах', () => {
  assert.equal(runGuards({ name: 'pwsh', arguments: null }), undefined)
  assert.equal(runGuards({ name: 'pwsh', arguments: 'строка' }), undefined)
  assert.equal(runGuards({ name: 'pwsh', arguments: { command: 42 } }), undefined)
})

check('guards регистрируются в сервисе tools', () => {
  const ctx = makeCtx()
  apply(ctx, { guards: { enabled: true } })
  assert.ok(ctx.toolScope && ctx.toolScope.guards)
  assert.ok(ctx.toolScope.guards.length >= 6)
})

check('guard, вернувший причину, отдаёт её модели', () => {
  const ctx = makeCtx()
  apply(ctx, { guards: { enabled: true } })
  const first = ctx.toolScope.guards[0]
  const reason = first({ name: 'pwsh', arguments: { command: 'godot --headless' } })
  assert.ok(typeof reason === 'string' && reason.length > 10)
})

check('журнал срабатываний пишется вне пакета (иначе HMR перезагружает плагин)', () => {
  const journalPath = stateFile('guard-denials.json')
  if (existsSync(journalPath)) rmSync(journalPath)

  const ctx = makeCtx()
  apply(ctx, { guards: { enabled: true } })
  const first = ctx.toolScope.guards[0]
  first({ name: 'pwsh', arguments: { command: 'godot --headless' } })

  assert.ok(existsSync(journalPath), 'журнал должен существовать после отказа')
  // Журнал не должен лежать внутри пакета: запись в пакет вызывает HMR-петлю.
  assert.ok(!journalPath.startsWith(ROOT), 'журнал не должен быть внутри пакета')
  const entries = JSON.parse(readFileSync(journalPath, 'utf8'))
  assert.ok(Array.isArray(entries) && entries.length >= 1)
  assert.equal(entries.at(-1).tool, 'pwsh')
  assert.ok(entries.at(-1).detail.includes('godot'))
  rmSync(journalPath)
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
