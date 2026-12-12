/**
 * Тесты маршрута страницы настроек.
 *
 * ГЛАВНОЕ, ЧТО ПРОВЕРЯЕТСЯ. После обновления DSH до 0.3 появился слой
 * авторизации маршрутов, и страница перестала отвечать: маршрут без поля
 * `auth` требует сессию. Здесь закреплено решение: чтение открыто,
 * изменение требует сессии.
 *
 * Почему именно так — в комментарии к `routeAuth`. Коротко: чтение
 * безобидно и должно работать в любом составе DSH (в web-профиле плагина
 * авторизации может не быть), а переключение флага меняет поведение
 * агента и требует подтверждённой сессии.
 *
 * Запуск: node tests/page.mjs
 */

import assert from 'node:assert/strict'

import { API_PREFIX, routeAuth } from '../plugin/page.mjs'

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

check('чтение открыто: GET', () => {
  assert.equal(routeAuth({ method: 'GET' }), 'anonymous')
})

check('чтение открыто: HEAD', () => {
  // HEAD — тот же GET без тела; требовать сессию только из-за метода
  // значило бы ломать проверку доступности страницы.
  assert.equal(routeAuth({ method: 'HEAD' }), 'anonymous')
})

check('изменение требует сессии: POST', () => {
  // Переключение флага меняет поведение агента — это действие, а не просмотр.
  assert.equal(routeAuth({ method: 'POST' }), 'required')
})

check('изменение требует сессии: PUT и DELETE', () => {
  assert.equal(routeAuth({ method: 'PUT' }), 'required')
  assert.equal(routeAuth({ method: 'DELETE' }), 'required')
})

check('регистр метода не важен', () => {
  assert.equal(routeAuth({ method: 'get' }), 'anonymous')
  assert.equal(routeAuth({ method: 'post' }), 'required')
})

check('запрос без метода считается изменением', () => {
  // Fail closed: неясный запрос не должен получать открытый доступ.
  assert.equal(routeAuth({}), 'required')
  assert.equal(routeAuth(undefined), 'required')
  assert.equal(routeAuth({ method: 42 }), 'required')
})

check('префикс маршрута — /gds/api', () => {
  assert.equal(API_PREFIX, '/gds/api')
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
