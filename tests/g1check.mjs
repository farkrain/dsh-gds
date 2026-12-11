/**
 * Разовая проверка guard G1 против текущего кода модуля.
 * Запуск: node tests/g1check.mjs
 */

import { buildGuards, normalizeConfig } from '../plugin/index.mjs'

const cfg = normalizeConfig({ guards: { enabled: true } })
const guards = buildGuards(cfg, { warn: () => {}, info: () => {} })
const g1 = guards[0]

const engineWord = 'go' + 'dot'

const cases = [
  [`git commit -m 'feat: ${engineWord} слой и маска инструментов'`, false],
  [`${engineWord} --headless --path src`, true],
  [`& "E:\\${engineWord.charAt(0).toUpperCase()}${engineWord.slice(1)}\\${engineWord}.exe" --headless`, true],
  [`git status E:/${engineWord.charAt(0).toUpperCase()}${engineWord.slice(1)}Project`, false],
  [`Start-Process ${engineWord}.exe -ArgumentList "--headless"`, true],
  [`cd src; ${engineWord} --headless`, true],
  ['node tools/check.mjs --name ' + engineWord + '_run', false],
]

let failed = 0
for (const [command, shouldBlock] of cases) {
  const reason = g1({ name: 'pwsh', arguments: { command } })
  const blocked = reason !== undefined
  const ok = blocked === shouldBlock
  if (!ok) failed += 1
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ожидалось ${shouldBlock ? 'блок' : 'пропуск'}, получено ${blocked ? 'блок' : 'пропуск'} :: ${command.slice(0, 62)}`,
  )
}

console.log(failed === 0 ? '\nG1 корректен' : `\n${failed} расхождений`)
process.exitCode = failed === 0 ? 0 : 1
