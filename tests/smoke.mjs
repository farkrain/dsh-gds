/**
 * Дымовой тест активации: apply() не бросает и ведёт себя по конфигурации.
 *
 * Запуск: node tests/smoke.mjs
 * Ничего не устанавливает и не трогает профиль — только подменяет контекст.
 */

import assert from 'node:assert/strict'

import { apply, name } from '../plugin/index.mjs'

let failures = 0
function check(label, run) {
  try {
    run()
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Минимальный контекст: журнал в память, inject вызывает фабрику с тем же объектом. */
function makeCtx() {
  const lines = []
  const sections = []
  const ctx = {
    logger: {
      info: (m) => lines.push(['info', m]),
      warn: (m) => lines.push(['warn', m]),
      error: (m) => lines.push(['error', m]),
      debug: (m) => lines.push(['debug', m]),
    },
    inject(services, factory) {
      assert.deepEqual(services, ['systemPrompt'])
      factory({ systemPrompt: { section: (s) => sections.push(s) } })
    },
    lines,
    sections,
  }
  return ctx
}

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

check('prompt.enabled: секция монтируется с текстом из rules/core.md', () => {
  const ctx = makeCtx()
  apply(ctx, { prompt: { enabled: true } })
  assert.equal(ctx.sections.length, 1)
  const [section] = ctx.sections
  assert.equal(section.name, 'project:era')
  assert.equal(section.order, 560)
  assert.ok(section.text.length > 100)
  assert.ok(section.text.includes('Android') === false)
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

check('tools/guards выключены: только информационный лог', () => {
  const ctx = makeCtx()
  apply(ctx, { tools: { enabled: false }, guards: { enabled: false } })
  assert.equal(ctx.sections.length, 0)
  assert.equal(ctx.lines.filter(([level]) => level === 'error').length, 0)
})

check('сбой systemPrompt не отменяет логирование и не бросает', () => {
  const ctx = makeCtx()
  ctx.inject = () => {
    throw new Error('сервис недоступен')
  }
  apply(ctx, { prompt: { enabled: true } })
  assert.ok(ctx.lines.some(([level]) => level === 'error'))
})

check('версия попадает в лог активации', () => {
  const ctx = makeCtx()
  apply(ctx, {})
  assert.ok(ctx.lines.some(([, m]) => m.includes('dsh-era') && m.includes('v0.1.0')))
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено`)
  process.exitCode = 1
} else {
  console.log('\nвсе проверки прошли')
}
