/**
 * Состояние плагина: журналы и кэш, которые не должны лежать в пакете.
 *
 * ПОЧЕМУ НЕ В ПАКЕТЕ. Первая версия писала `state/plugin.log` рядом с кодом.
 * DSH следит за каталогом установленного плагина (HMR), поэтому каждая запись
 * в журнал выглядела как изменение пакета и перезагружала плагин — который
 * снова писал в журнал. За один вечер накопилось 715 строк и десятки
 * активаций в одну миллисекунду, причём при перезагрузке конфигурация
 * приходила пустой, и модули молча выключались.
 *
 * Поэтому состояние живёт в `$DSH_HOME/state/dsh-era/`, вне пакета:
 * HMR его не видит, конфигурация применяется штатно.
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Корень состояния: `$DSH_HOME/state/dsh-era`. */
export function stateDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'state', 'dsh-era')
}

/** Путь к файлу состояния с созданием каталога. */
export function stateFile(name) {
  const dir = stateDir()
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* если каталог не создался, запись просто не произойдёт */
  }
  return join(dir, name)
}

/** Корень DSH: `$DSH_HOME` или `~/.dsh`. */
export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}
