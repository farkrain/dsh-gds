/**
 * Печать PDF через браузер.
 *
 * Почему браузер, а не библиотека: PDF с кириллицей требует встроенного шрифта
 * с кириллицей, а любая библиотека без зависимостей этого не умеет. Chromium
 * (Edge или Chrome) есть на каждой Windows-машине, сам подставляет системные
 * шрифты и корректно печатает таблицы, заголовки и разрывы страниц.
 *
 * Проверено на живом прогоне: русский текст, таблица и заголовки переходят
 * в PDF без искажений.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Возможные места установки браузера на Windows. */
function browserCandidates() {
  const programFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const localAppData = process.env['LOCALAPPDATA'] ?? ''
  const list = [
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ]
  if (localAppData !== '') {
    list.push(join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  return list
}

/** Первый найденный браузер или null. */
export function findBrowser() {
  for (const candidate of browserCandidates()) {
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      /* недоступный путь — просто пробуем следующий */
    }
  }
  return null
}

/** Аргументы печати. Отдельная функция, чтобы её можно было проверить тестом. */
export function printArguments(htmlPath, pdfPath) {
  const url = `file:///${htmlPath.replace(/\\/g, '/')}`
  return [
    '--headless',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--virtual-time-budget=10000',
    '--no-pdf-header-footer',
    `--print-to-pdf=${pdfPath}`,
    url,
  ]
}
