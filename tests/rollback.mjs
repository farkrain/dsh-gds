/**
 * Тесты отката: профиль возвращается в состояние «без dsh-gds».
 *
 * Зачем: это операция, которая **правит файл настроек**, от которого зависит
 * запуск DSH. Ошибка здесь либо ломает профиль, либо молча стирает чужие
 * настройки. Поэтому проверяется не «убралось ли», а «убралось ли только
 * своё и осталось ли чужое».
 *
 * Запуск: node tests/rollback.mjs
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PACKAGE_NAME,
  backupDir,
  joinPatchRows,
  planRollback,
  profileDir,
  readProfile,
  rollbackBoundaries,
  rollbackProfile,
  splitPatchRows,
  stripPackageJson,
} from '../plugin/rollback.mjs'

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

const PATCH_HEADER = `# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries.
`

const PATCH_WITH_PLUGIN = `${PATCH_HEADER}- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    preference: dark
- id: dsh-gds
  name: dsh-gds
  config:
    prompt:
      enabled: true
    guards:
      enabled: true
- id: godot-skill
  disabled: true
`

const PATCH_WITHOUT_PLUGIN = `${PATCH_HEADER}- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    preference: dark
- id: godot-skill
  disabled: true
`

const PACKAGE_WITH_PLUGIN = {
  name: 'dsh-profile-desktop',
  private: true,
  dependencies: {
    'dsh-gds': 'link:E:/dsh-gds',
    'godot-bridge': 'github:Smalldy/godot-bridge#v0.3.0',
  },
  dsh: {
    profile: {
      bundles: ['@deepseek-ai/dsh-base', 'godot-bridge', 'dsh-gds'],
    },
  },
}

/** Временный каталог профиля с установленным плагином. */
function profileWithPlugin() {
  const home = mkdtempSync(join(tmpdir(), 'era-rb-'))
  const dir = profileDir('test', home)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(PACKAGE_WITH_PLUGIN, null, 2)}\n`, 'utf8')
  writeFileSync(join(dir, 'cordis.patch.yml'), PATCH_WITH_PLUGIN, 'utf8')
  return { home, dir }
}

// ── разбор патча ─────────────────────────────────────────────────────────────

check('splitPatchRows: находит строки по id', () => {
  const { header, rows } = splitPatchRows(PATCH_WITH_PLUGIN)
  assert.ok(header.startsWith('# Your patch layer'), 'шапка с комментариями сохраняется')
  assert.deepEqual(rows.map((row) => row.id), ['ui-theme', 'dsh-gds', 'godot-skill'])
})

check('splitPatchRows: пустой файл даёт пустой список', () => {
  assert.deepEqual(splitPatchRows(''), { header: '', rows: [] })
  assert.deepEqual(splitPatchRows('# только комментарий\n'), { header: '# только комментарий\n', rows: [] })
})

check('joinPatchRows: текст без плагина совпадает с ожидаемым байт в байт', () => {
  // Откат — текстовая операция: комментарии и порядок чужих строк должны
  // пережить её без изменений.
  const { header, rows } = splitPatchRows(PATCH_WITH_PLUGIN)
  const kept = rows.filter((row) => row.id !== PACKAGE_NAME)
  assert.equal(joinPatchRows(header, kept), PATCH_WITHOUT_PLUGIN)
})

check('joinPatchRows: шапка не теряется при удалении первой строки', () => {
  const text = `${PATCH_HEADER}- id: dsh-gds\n  name: dsh-gds\n- id: other\n  disabled: true\n`
  const { header, rows } = splitPatchRows(text)
  const kept = rows.filter((row) => row.id !== PACKAGE_NAME)
  const result = joinPatchRows(header, kept)
  assert.ok(result.startsWith('# Your patch layer'))
  assert.ok(result.includes('- id: other'))
  assert.ok(!result.includes('dsh-gds'))
})

// ── package.json ─────────────────────────────────────────────────────────────

check('stripPackageJson: убирает зависимость и бандл', () => {
  const text = stripPackageJson(JSON.stringify(PACKAGE_WITH_PLUGIN, null, 2))
  const data = JSON.parse(text)
  assert.equal(data.dependencies[PACKAGE_NAME], undefined)
  assert.deepEqual(data.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'godot-bridge'])
})

check('stripPackageJson: чужие плагины остаются', () => {
  // Главное свойство отката: он не «восстанавливает копию», а убирает своё.
  const text = stripPackageJson(JSON.stringify(PACKAGE_WITH_PLUGIN, null, 2))
  const data = JSON.parse(text)
  assert.equal(data.dependencies['godot-bridge'], 'github:Smalldy/godot-bridge#v0.3.0')
})

check('stripPackageJson: форматирование профиля сохранено', () => {
  const text = stripPackageJson(JSON.stringify(PACKAGE_WITH_PLUGIN, null, 2))
  assert.ok(text.endsWith('\n'), 'перевод строки в конце нужен для git')
  assert.ok(text.includes('\n  "dependencies": {'), 'отступ два пробела')
  assert.ok(!text.includes('\r\n'), 'CRLF не появляется')
})

check('stripPackageJson: правки, сделанные после установки, не теряются', () => {
  // Сценарий: после установки плагина человек добавил другой плагин.
  // Восстановление старой копии стёрло бы его — откат обязан убрать только своё.
  const later = structuredClone(PACKAGE_WITH_PLUGIN)
  later.dependencies['dsh-new-plugin'] = '^1.0.0'
  later.dsh.profile.bundles.push('dsh-new-plugin')
  const text = stripPackageJson(JSON.stringify(later, null, 2))
  const data = JSON.parse(text)
  assert.equal(data.dependencies['dsh-new-plugin'], '^1.0.0', 'добавленный позже плагин остался')
  assert.ok(data.dsh.profile.bundles.includes('dsh-new-plugin'))
  assert.ok(!data.dsh.profile.bundles.includes(PACKAGE_NAME))
})

// ── план ─────────────────────────────────────────────────────────────────────

check('planRollback: находит всё, что завёл плагин', () => {
  const { home, dir } = profileWithPlugin()
  try {
    const plan = planRollback(dir)
    assert.equal(plan.removeDependency, true)
    assert.equal(plan.removeBundle, true)
    assert.deepEqual(plan.removePatchIds, ['dsh-gds'])
    assert.equal(plan.needed, true)
    assert.deepEqual(plan.problems, [])
    assert.ok(plan.keep.includes('godot-bridge'), 'чужое в списке «остаётся»')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('planRollback: ничего не пишет', () => {
  const { home, dir } = profileWithPlugin()
  try {
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    planRollback(dir)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before)
    assert.ok(existsSync(join(dir, 'cordis.patch.yml')))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('planRollback: чистый профиль не требует отката', () => {
  const home = mkdtempSync(join(tmpdir(), 'era-rb-clean-'))
  try {
    const dir = profileDir('test', home)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ dependencies: {} }, null, 2)}\n`, 'utf8')
    writeFileSync(join(dir, 'cordis.patch.yml'), PATCH_HEADER, 'utf8')
    const plan = planRollback(dir)
    assert.equal(plan.needed, false)
    assert.deepEqual(plan.problems, [])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('planRollback: битый package.json — проблема, а не молчание', () => {
  const home = mkdtempSync(join(tmpdir(), 'era-rb-broken-'))
  try {
    const dir = profileDir('test', home)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{ битый json', 'utf8')
    writeFileSync(join(dir, 'cordis.patch.yml'), PATCH_HEADER, 'utf8')
    const plan = planRollback(dir)
    assert.ok(plan.problems.length > 0, 'ошибка разбора должна быть названа')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// ── выполнение ───────────────────────────────────────────────────────────────

check('rollbackProfile: убирает плагин из обоих файлов', () => {
  const { home, dir } = profileWithPlugin()
  try {
    const result = rollbackProfile(dir, { backupDir: backupDir(home) })
    assert.equal(result.ok, true)
    assert.equal(result.nothing, false)
    assert.equal(result.removed.length, 3)

    const data = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(data.dependencies[PACKAGE_NAME], undefined)
    assert.ok(!data.dsh.profile.bundles.includes(PACKAGE_NAME))
    assert.ok(!readFileSync(join(dir, 'cordis.patch.yml'), 'utf8').includes('dsh-gds'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: чужое содержимое профиля цело', () => {
  const { home, dir } = profileWithPlugin()
  try {
    rollbackProfile(dir, { backupDir: backupDir(home) })
    const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.ok(patch.startsWith('# Your patch layer'), 'шапка с комментариями на месте')
    assert.ok(patch.includes('- id: ui-theme'))
    assert.ok(patch.includes('- id: godot-skill'))
    const data = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(data.dependencies['godot-bridge'], 'github:Smalldy/godot-bridge#v0.3.0')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: снимает копию до изменения', () => {
  const { home, dir } = profileWithPlugin()
  try {
    const result = rollbackProfile(dir, { backupDir: backupDir(home) })
    assert.equal(result.backups.length, 2, 'копии package.json и cordis.patch.yml')
    const names = readdirSync(backupDir(home))
    assert.ok(names.some((name) => name.startsWith('package.json.before-rollback-')))
    assert.ok(names.some((name) => name.startsWith('cordis.patch.yml.before-rollback-')))

    // Копия содержит плагин — то есть откат отката возможен.
    const backupPatch = readdirSync(backupDir(home)).find((name) => name.startsWith('cordis.patch.yml'))
    const text = readFileSync(join(backupDir(home), backupPatch), 'utf8')
    assert.ok(text.includes('- id: dsh-gds'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: копии ложатся в переданный home, а не в живой', () => {
  // Ошибка, найденная на прогоне: откат на копии профиля писал снимки в
  // боевой $DSH_HOME/state. Следующая настоящая отмена затёрла бы их.
  const { home, dir } = profileWithPlugin()
  try {
    rollbackProfile(dir, { backupDir: backupDir(home) })
    assert.ok(existsSync(backupDir(home)), 'копии в тестовом home')
    assert.ok(backupDir(home).startsWith(home), 'путь копий внутри переданного home')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: повторный прогон ничего не делает', () => {
  const { home, dir } = profileWithPlugin()
  try {
    rollbackProfile(dir, { backupDir: backupDir(home) })
    const patchAfter = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    const packageAfter = readFileSync(join(dir, 'package.json'), 'utf8')
    const second = rollbackProfile(dir, { backupDir: backupDir(home) })
    assert.equal(second.ok, true)
    assert.equal(second.nothing, true)
    assert.equal(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), patchAfter)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), packageAfter)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: битый профиль не правится вслепую', () => {
  const home = mkdtempSync(join(tmpdir(), 'era-rb-guard-'))
  try {
    const dir = profileDir('test', home)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{ битый', 'utf8')
    writeFileSync(join(dir, 'cordis.patch.yml'), PATCH_WITH_PLUGIN, 'utf8')
    const result = rollbackProfile(dir, { backupDir: backupDir(home) })
    assert.equal(result.ok, false)
    assert.ok(result.problems.length > 0)
    // Файл не тронут: испортить профиль хуже, чем не откатить.
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), '{ битый')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

check('rollbackProfile: строка preset-era в профиле тоже убирается', () => {
  // Пресет объявлен в патче бандла, но переопределение могло попасть в
  // профиль — тогда это тоже наша строка.
  const home = mkdtempSync(join(tmpdir(), 'era-rb-preset-'))
  try {
    const dir = profileDir('test', home)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ dependencies: { 'dsh-gds': 'link:x' } }, null, 2)}\n`, 'utf8')
    writeFileSync(
      join(dir, 'cordis.patch.yml'),
      `${PATCH_HEADER}- id: dsh-gds\n  name: dsh-gds\n- id: preset-era\n  config:\n    id: era\n- id: other\n  disabled: true\n`,
      'utf8',
    )
    const plan = planRollback(dir)
    assert.deepEqual(plan.removePatchIds.sort(), ['dsh-gds', 'preset-era'])

    rollbackProfile(dir, { backupDir: backupDir(home) })
    const patch = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.ok(!patch.includes('preset-era'))
    assert.ok(patch.includes('- id: other'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// ── границы ──────────────────────────────────────────────────────────────────

check('границы отката названы явно', () => {
  // Человек должен видеть, что осталось: иначе «откатил» читается как
  // «ничего не осталось», и пакет с журналом становятся сюрпризом.
  const lines = rollbackBoundaries()
  assert.ok(lines.length >= 4)
  const text = lines.join(' ')
  assert.ok(text.includes('E:\\dsh-gds'), 'пакет остаётся')
  assert.ok(text.includes('state'), 'журнал остаётся')
  assert.ok(text.includes('проект'), 'файлы проекта не трогаются')
})

check('readProfile: называет каталог и оба пути', () => {
  const { home, dir } = profileWithPlugin()
  try {
    const profile = readProfile(dir)
    assert.equal(profile.dir, dir)
    assert.ok(profile.packagePath.endsWith('package.json'))
    assert.ok(profile.patchPath.endsWith('cordis.patch.yml'))
    assert.equal(profile.packageError, '')
    assert.equal(profile.patchError, '')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
