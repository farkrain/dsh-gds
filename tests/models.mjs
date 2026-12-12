/**
 * Тесты моделей: роли, маршрутизация, сервер.
 *
 * Главное, что проверяется: решение о маршруте всегда объясняется. «Почему
 * на облако» — самый частый вопрос, и маршрутизация без причины выглядит
 * произволом. Поэтому у каждого маршрута есть reason, и тесты смотрят на него.
 *
 * Сеть не дёргается: `serverStatus` проверяется на заведомо закрытом порту,
 * а скрипт сервера — на несуществующем пути.
 *
 * Запуск: node tests/models.mjs
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CARD_FIELDS,
  LOCAL_PROVIDERS,
  ROLES,
  ROLE_TITLES,
  cardMissing,
  describeRoles,
  ensureServer,
  formatModelRef,
  isLocal,
  parseModelRef,
  resolveRoles,
  routeTask,
  runServerScript,
  serverStatus,
  shouldStopBeforeBuild,
  stopServer,
} from '../plugin/models.mjs'
import { normalizeConfig } from '../plugin/config.mjs'

let failures = 0
let passed = 0
async function check(label, run) {
  try {
    await run()
    passed += 1
    console.log(`ok   ${label}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'dsh-gds-models-'))
const cleanup = () => rmSync(tmp, { recursive: true, force: true })

/** Конфигурация с настроенными ролями. */
function cfg(overrides = {}) {
  return normalizeConfig({
    models: {
      director: 'plusvibe/deepseek-v4.1-flash-1017',
      executor: 'strata-iq3/qwen4-35b-a3b-ud-iq3_xxs',
      reviewer: 'same',
      localFirst: true,
      localBaseUrl: 'http://127.0.0.1:59998',
      localContext: 65536,
      serverScript: '',
      ...overrides,
    },
  })
}

/** Полная карточка. */
function card() {
  return {
    title: 'Сделать удар',
    where: 'src/combat/',
    done: 'тест проходит',
    excluded: 'интерфейс не трогаем',
  }
}

// ── разбор ссылки на модель ──────────────────────────────────────────────────

await check('parseModelRef: провайдер и модель', () => {
  assert.deepEqual(parseModelRef('strata-iq3/qwen4-35b-a3b-ud-iq3_xxs'), {
    provider: 'strata-iq3',
    model: 'qwen4-35b-a3b-ud-iq3_xxs',
  })
})

await check('parseModelRef: имя модели со слэшем не ломается', () => {
  assert.deepEqual(parseModelRef('plusvibe/z-ai/glm-5.4'), {
    provider: 'plusvibe',
    model: 'z-ai/glm-5.4',
  })
})

await check('parseModelRef: пусто — null', () => {
  assert.equal(parseModelRef(''), null)
  assert.equal(parseModelRef('   '), null)
  assert.equal(parseModelRef(undefined), null)
})

await check('parseModelRef: без провайдера', () => {
  assert.deepEqual(parseModelRef('какая-то-модель'), { provider: '', model: 'какая-то-модель' })
})

await check('formatModelRef: собирает обратно', () => {
  assert.equal(formatModelRef('strata', 'qwen4'), 'strata/qwen4')
  assert.equal(formatModelRef('', 'qwen4'), 'qwen4')
})

// ── роли ─────────────────────────────────────────────────────────────────────

await check('resolveRoles: reviewer «same» берёт модель исполнителя', () => {
  const roles = resolveRoles({
    director: 'plusvibe/deepseek',
    executor: 'strata-iq3/qwen4',
    reviewer: 'same',
  })
  assert.equal(roles.reviewer.model, 'qwen4')
  assert.equal(roles.reviewer.provider, 'strata-iq3')
  assert.equal(roles.sameReviewer, true)
})

await check('resolveRoles: пустой reviewer тоже означает «same»', () => {
  const roles = resolveRoles({ director: 'a/b', executor: 'c/d', reviewer: '' })
  assert.equal(roles.reviewer.model, 'd')
  assert.equal(roles.sameReviewer, true)
})

await check('resolveRoles: своя модель ревьюера уважается', () => {
  const roles = resolveRoles({ director: 'a/b', executor: 'c/d', reviewer: 'e/f' })
  assert.equal(roles.reviewer.model, 'f')
  assert.equal(roles.sameReviewer, false)
})

await check('resolveRoles: ненастроенная роль даёт null', () => {
  const roles = resolveRoles({ director: '', executor: '', reviewer: 'same' })
  assert.equal(roles.director.ref, null)
  assert.equal(roles.executor.ref, null)
  assert.equal(roles.reviewer.ref, null)
})

await check('три роли объявлены с названиями', () => {
  assert.deepEqual(ROLES, ['director', 'executor', 'reviewer'])
  for (const role of ROLES) assert.ok(ROLE_TITLES[role], `нет названия для ${role}`)
})

// ── локальность ──────────────────────────────────────────────────────────────

await check('isLocal: локальные провайдеры узнаются', () => {
  for (const provider of LOCAL_PROVIDERS) assert.equal(isLocal(provider), true, provider)
  assert.equal(isLocal('plusvibe'), false)
  assert.equal(isLocal('zveno'), false)
})

await check('isLocal: регистр не важен', () => {
  assert.equal(isLocal('STRATA-IQ3'), true)
})

await check('isLocal: пусто — не локальная', () => {
  assert.equal(isLocal(''), false)
  assert.equal(isLocal(undefined), false)
})

// ── карточка ─────────────────────────────────────────────────────────────────

await check('cardMissing: полная карточка — пусто', () => {
  assert.deepEqual(cardMissing(card()), [])
})

await check('cardMissing: называет все недостающие поля', () => {
  assert.deepEqual(cardMissing({ title: 'Есть' }), ['where', 'done', 'excluded'])
})

await check('cardMissing: пустая строка считается отсутствием', () => {
  const partial = card()
  partial.where = '   '
  assert.deepEqual(cardMissing(partial), ['where'])
})

await check('cardMissing: без карточки не хватает всего', () => {
  assert.deepEqual(cardMissing(undefined), CARD_FIELDS)
  assert.deepEqual(cardMissing({}), CARD_FIELDS)
})

// ── маршрутизация ────────────────────────────────────────────────────────────

await check('routeTask: полная карточка идёт на локальную', () => {
  const route = routeTask({ card: card() }, cfg())
  assert.equal(route.role, 'executor')
  assert.equal(route.local, true)
  assert.ok(route.reason.includes('локальная'))
})

await check('routeTask: неполная карточка идёт на облако с причиной', () => {
  const route = routeTask({ card: { title: 'Есть' } }, cfg())
  assert.equal(route.role, 'director')
  assert.equal(route.local, false)
  assert.ok(route.reason.includes('карточка не готова'), route.reason)
  assert.ok(route.reason.includes('где'), route.reason)
})

await check('routeTask: localFirst=false отправляет на облако', () => {
  const route = routeTask({ card: card() }, cfg({ localFirst: false }))
  assert.equal(route.role, 'director')
  assert.ok(route.reason.includes('localFirst'))
})

await check('routeTask: не влезает в окно — облако', () => {
  const route = routeTask({ card: card(), estimatedTokens: 100000 }, cfg({ localContext: 65536 }))
  assert.equal(route.role, 'director')
  assert.ok(route.reason.includes('не влезает'), route.reason)
})

await check('routeTask: не влезает, но делится — локальная', () => {
  const route = routeTask(
    { card: card(), estimatedTokens: 100000, splittable: true },
    cfg({ localContext: 65536 }),
  )
  assert.equal(route.role, 'executor')
})

await check('routeTask: влезает в окно — локальная', () => {
  const route = routeTask({ card: card(), estimatedTokens: 50000 }, cfg({ localContext: 65536 }))
  assert.equal(route.role, 'executor')
})

await check('routeTask: без оценки размера не угадывает', () => {
  const route = routeTask({ card: card() }, cfg({ localContext: 65536 }))
  assert.equal(route.role, 'executor', 'нет оценки — нет повода отправлять на облако')
})

await check('routeTask: у каждого решения есть причина', () => {
  const cases = [
    { task: { card: card() }, config: cfg() },
    { task: { card: {} }, config: cfg() },
    { task: { card: card() }, config: cfg({ localFirst: false }) },
    { task: { card: card(), estimatedTokens: 999999 }, config: cfg() },
  ]
  for (const item of cases) {
    const route = routeTask(item.task, item.config)
    assert.ok(typeof route.reason === 'string' && route.reason.length > 5, JSON.stringify(route))
    assert.ok(route.role === 'director' || route.role === 'executor')
    assert.equal(typeof route.local, 'boolean')
  }
})

await check('routeTask: роль director — облачная модель из конфигурации', () => {
  const route = routeTask({ card: {} }, cfg())
  assert.equal(route.provider, 'plusvibe')
  assert.equal(route.model, 'deepseek-v4.1-flash-1017')
})

await check('routeTask: роль executor — локальная модель из конфигурации', () => {
  const route = routeTask({ card: card() }, cfg())
  assert.equal(route.provider, 'strata-iq3')
  assert.equal(route.model, 'qwen4-35b-a3b-ud-iq3_xxs')
})

// ── состояние сервера ────────────────────────────────────────────────────────

await check('serverStatus: закрытый порт — up false, не исключение', async () => {
  const status = await serverStatus('http://127.0.0.1:59998', 800)
  assert.equal(status.up, false)
  assert.ok(status.error.length > 0)
})

await check('serverStatus: пустой адрес объясняется', async () => {
  const status = await serverStatus('', 500)
  assert.equal(status.up, false)
  assert.ok(status.error.includes('адрес'))
})

await check('serverStatus: битый адрес не бросает', async () => {
  const status = await serverStatus('не-адрес', 500)
  assert.equal(status.up, false)
})

// ── запуск сервера ───────────────────────────────────────────────────────────

await check('runServerScript: нет скрипта — понятная причина', async () => {
  const run = await runServerScript('', 'status', 2000)
  assert.equal(run.ok, false)
  assert.ok(run.output.includes('не найден'))
})

await check('runServerScript: несуществующий путь — понятная причина', async () => {
  const run = await runServerScript(join(tmp, 'нет.ps1'), 'status', 2000)
  assert.equal(run.ok, false)
  assert.ok(run.output.includes('не найден'))
})

await check('runServerScript: находит оболочку, даже если pwsh не установлен', async () => {
  // На этой машине pwsh (PowerShell 7) отсутствует, есть только powershell.exe.
  // Скрипт должен отработать через запасную оболочку, а не упасть с ENOENT.
  const script = join(tmp, 'echo-action.ps1')
  writeFileSync(script, 'param([string]$Action = "status")\nWrite-Output "action=$Action"\n', 'utf8')
  const run = await runServerScript(script, 'status', 60000)
  assert.equal(run.ok, true, `оболочка ${run.shell}: ${run.output}`)
  assert.ok(run.output.includes('action=status'), run.output)
  assert.ok(typeof run.shell === 'string' && run.shell !== '')
})

await check('ensureServer: автозапуск выключен — говорит прямо', async () => {
  const ensured = await ensureServer(cfg({ autoStartServer: false }))
  assert.equal(ensured.ready, false)
  assert.equal(ensured.started, false)
  assert.ok(ensured.reason.includes('автозапуск выключен'), ensured.reason)
})

await check('ensureServer: сервер не поднят и скрипта нет — не притворяется', async () => {
  const ensured = await ensureServer(cfg())
  assert.equal(ensured.ready, false)
  assert.ok(ensured.reason.includes('не удался'), ensured.reason)
})

await check('stopServer: без скрипта не бросает и не врёт про успех', async () => {
  // Порт 59998 закрыт, поэтому «сервер не отвечает» — правда, и остановка
  // считается успешной. Важно другое: функция не бросает и возвращает
  // причину, а не только код скрипта, которого нет.
  const stopped = await stopServer(cfg())
  assert.ok(typeof stopped.output === 'string')
  assert.ok(stopped.output.includes('не найден'), stopped.output)
  assert.equal(typeof stopped.reason, 'string')
  assert.ok(stopped.reason.length > 0)
})

await check('stopServer: проверяет, что сервер действительно остановился', async () => {
  // Сервер на этом порту не запущен, поэтому остановка честно успешна.
  // Главное — функция возвращает stillUp и reason, а не только код скрипта.
  const stopped = await stopServer(cfg())
  assert.equal(typeof stopped.stillUp, 'boolean')
  assert.equal(stopped.stillUp, false, 'на закрытом порту сервер не может остаться живым')
})

await check('shouldStopBeforeBuild: только при включённой настройке', () => {
  assert.equal(shouldStopBeforeBuild(cfg(), 'build'), true)
  assert.equal(shouldStopBeforeBuild(cfg(), 'export'), true)
  assert.equal(shouldStopBeforeBuild(cfg(), 'read'), false)
  assert.equal(shouldStopBeforeBuild(cfg({ stopBeforeBuild: false }), 'build'), false)
})

// ── описание ─────────────────────────────────────────────────────────────────

await check('describeRoles: называет все три роли', () => {
  const text = describeRoles(cfg())
  assert.ok(text.includes('директор'), text)
  assert.ok(text.includes('исполнитель'), text)
  assert.ok(text.includes('ревьюер'), text)
  assert.ok(text.includes('как исполнитель'), text)
})

await check('describeRoles: помечает локальную и облачную', () => {
  const text = describeRoles(cfg())
  assert.ok(text.includes('локальная'))
  assert.ok(text.includes('облачная'))
})

await check('describeRoles: ненастроенная роль названа', () => {
  const text = describeRoles(normalizeConfig({ models: { director: '', executor: '' } }))
  assert.ok(text.includes('не настроена'), text)
})

// ── конфигурация ─────────────────────────────────────────────────────────────

await check('конфигурация: поля моделей имеют значения по умолчанию', () => {
  const config = normalizeConfig({})
  assert.equal(config.models.reviewer, 'same')
  assert.equal(config.models.localFirst, true)
  assert.equal(config.models.autoStartServer, true)
  assert.equal(config.models.stopBeforeBuild, true)
  assert.equal(config.models.serverAction, 'iq3-64k')
  assert.equal(config.models.stopAction, 'stop')
  assert.equal(config.models.localBaseUrl, '')
})

await check('конфигурация: мусорные типы заменяются', () => {
  const config = normalizeConfig({ models: { localContext: 'много', localFirst: 'да' } })
  assert.equal(config.models.localContext, 0)
  assert.equal(config.models.localFirst, true)
})

cleanup()

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
