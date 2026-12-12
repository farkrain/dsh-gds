/**
 * Тесты понятности пользовательских текстов.
 *
 * ЗАЧЕМ. «Понятно даже школьнику» — не лозунг, а проверяемое свойство:
 * короткое описание, без флагов, без жаргона, а если термин остался —
 * рядом есть объяснение. Всё это считается, и всё это легко нарушить
 * молча: слово вернули в текст, подсказку забыли.
 *
 * Запуск: node tests/readability.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  EXPLAINED,
  JARGON,
  audit,
  averageSentenceLength,
  jargonHits,
  longSentenceShare,
  longWords,
  sentences,
  unexplainedTerms,
  userFacingTexts,
  words,
} from '../tools/gds-readability.mjs'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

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

// ── измерение ────────────────────────────────────────────────────────────────

check('sentences: делит по точке, вопросу, восклицанию', () => {
  assert.equal(sentences('Первое. Второе? Третье!').length, 3)
})

check('sentences: пустой текст не даёт предложений', () => {
  assert.deepEqual(sentences(''), [])
})

check('words: пунктуация не считается словом', () => {
  assert.deepEqual(words('раз, два — три.'), ['раз', 'два', 'три'])
})

check('averageSentenceLength: короткие предложения', () => {
  // Два предложения по три слова.
  assert.equal(averageSentenceLength('Один два три. Четыре пять шесть.'), 3)
})

check('averageSentenceLength: пустой текст даёт ноль', () => {
  assert.equal(averageSentenceLength(''), 0)
})

check('longSentenceShare: доля длинных считается', () => {
  const text = 'Коротко. ' + 'слово '.repeat(30) + '.'
  assert.equal(longSentenceShare(text, 20), 0.5)
})

check('longWords: находит канцеляризм', () => {
  const found = longWords('Это переинициализация и взаимообусловленность')
  assert.ok(found.includes('переинициализация'), found.join(', '))
  assert.ok(found.includes('взаимообусловленность'), found.join(', '))
})

check('longWords: обычные слова не трогает', () => {
  assert.deepEqual(longWords('Проект работает хорошо'), [])
})

// ── жаргон ───────────────────────────────────────────────────────────────────

check('jargonHits: находит термин', () => {
  assert.ok(jargonHits('Отказы guards').includes('guard'))
})

check('jargonHits: чистый текст без находок', () => {
  assert.deepEqual(jargonHits('Задача выполнена'), [])
})

check('jargonHits: регистр не важен', () => {
  assert.ok(jargonHits('DRIFT найден').includes('drift'))
})

check('unexplainedTerms: термин с подсказкой не нарушение', () => {
  const keys = new Set(['tokensHint', 'contextHint'])
  assert.deepEqual(unexplainedTerms('Сколько токенов', keys), [])
})

check('unexplainedTerms: термин без подсказки — нарушение', () => {
  // Именно это ловит нарушение принципа «объяснять, а не заменять»:
  // слово вернули в текст, а подсказку забыли.
  const missing = unexplainedTerms('Сколько токенов', new Set())
  assert.equal(missing.length, 1, missing.join('; '))
  assert.ok(missing[0].includes('tokensHint'), missing[0])
})

check('unexplainedTerms: термин без подсказки в словаре — нарушение', () => {
  // Подсказка объявлена в EXPLAINED, но в словаре интерфейса её нет:
  // человек увидит слово и не увидит объяснения.
  const missing = unexplainedTerms('Открыт спринт', new Set(['tokensHint']))
  assert.equal(missing.length, 1, missing.join('; '))
  assert.ok(missing[0].includes('sprintHint'), missing[0])
})

// ── тексты проекта ───────────────────────────────────────────────────────────

check('userFacingTexts: находит описания скиллов и команд', () => {
  const texts = userFacingTexts()
  assert.ok(texts.some((item) => item.kind === 'описание скилла'), 'нет описаний скиллов')
  assert.ok(texts.some((item) => item.kind === 'описание команды'), 'нет описаний команд')
  assert.ok(texts.length >= 30, `всего ${texts.length} текстов — подозрительно мало`)
})

check('userFacingTexts: подписи страницы только из русского словаря', () => {
  // Первая версия парсера захватывала объекты стилей ниже словаря: 302
  // «ключа» вместо 86, и «жаргон» находился в CSS. Проверяем границу.
  const texts = userFacingTexts()
  const page = texts.filter((item) => item.kind === 'подпись страницы')
  assert.ok(page.length >= 60 && page.length <= 120, `подписей ${page.length}`)
  for (const item of page) {
    assert.ok(!item.text.includes('var(--dsw'), `в подписи стиль: ${item.where}`)
    assert.ok(!item.text.includes('px'), `в подписи размер: ${item.where}`)
  }
})

check('в пользовательских текстах нет жаргона', () => {
  const result = audit()
  const bad = result.rows.filter((row) => row.jargon.length > 0)
  assert.deepEqual(
    bad.map((row) => `${row.where}: ${row.jargon.join(',')}`),
    [],
  )
})

check('у каждого оставленного термина есть объяснение', () => {
  // «Объяснять, а не заменять» — решение, которое нарушают молча.
  const result = audit()
  const bad = result.rows.filter((row) => row.unexplained.length > 0)
  assert.deepEqual(
    bad.map((row) => `${row.where}: ${row.unexplained.join(',')}`),
    [],
  )
})

check('каждый термин из EXPLAINED объяснён в обоих языках', () => {
  // Иначе на английском подсказки не будет, и слово останется голым.
  const result = audit()
  const keys = new Set(result.rows.filter((row) => row.kind === 'подпись страницы').map((row) => row.where))
  for (const hintKey of Object.values(EXPLAINED)) {
    assert.ok(
      [...keys].some((where) => where.endsWith(`:${hintKey}`)),
      `нет подсказки ${hintKey} в словаре`,
    )
  }
})

check('описания скиллов не длиннее 250 символов', () => {
  const skills = userFacingTexts().filter((item) => item.kind === 'описание скилла')
  for (const item of skills) {
    assert.ok(item.text.length <= 250, `${item.where}: ${item.text.length} символов`)
  }
})

check('средняя длина предложения в пользовательских текстах в норме', () => {
  // Тексты короткие: это подписи, а не абзацы. Норма мягкая — ловит
  // появление длинного абзаца в интерфейсе.
  const result = audit()
  assert.ok(result.summary.average <= 20, `средняя ${result.summary.average.toFixed(1)}`)
})

// ── негативная проверка: аудит обязан ловить ─────────────────────────────────

check('аудит ловит жаргон в подставленном тексте', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-read-'))
  try {
    // Мини-копия репозитория: один скилл с жаргоном.
    mkdirSync(join(dir, 'skills', 'test'), { recursive: true })
    mkdirSync(join(dir, 'plugin'), { recursive: true })
    writeFileSync(
      join(dir, 'skills', 'test', 'SKILL.md'),
      '---\nname: test\ndescription: "Проверить drift в guards"\n---\n',
      'utf8',
    )
    writeFileSync(join(dir, 'plugin', 'commands.mjs'), '', 'utf8')
    writeFileSync(join(dir, 'plugin', 'live.mjs'), '', 'utf8')
    writeFileSync(join(dir, 'client.js'), 'const RU = {\n      x: "y",\n    }\n', 'utf8')

    const result = audit(dir)
    assert.ok(result.summary.withJargon > 0, 'жаргон не найден в подставленном тексте')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

check('JARGON не содержит обычных русских слов', () => {
  // Иначе аудит требует переписывать нормальный текст: «расхождение»,
  // «каталог», «модуль» понимает любой.
  for (const word of ['расхождени', 'каталог', 'модуль', 'плагин', 'сущност']) {
    assert.ok(!JARGON.includes(word), `«${word}» — обычное слово, не жаргон`)
  }
})

if (failures > 0) {
  console.log(`\n${failures} проверок провалено, ${passed} прошло`)
  process.exitCode = 1
} else {
  console.log(`\nвсе проверки прошли: ${passed}`)
}
