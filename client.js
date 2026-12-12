/**
 * Клиентская часть страницы настроек dsh-gds.
 *
 * Формат — как у всех клиентских бандлов DSH: фабрика, зарегистрированная в
 * `window.__ModuleLoader__`. React берётся из таблицы модулей браузера, второй
 * экземпляр не устанавливается.
 *
 * Правила, которых здесь держимся (dsh-doc, references/practices.md):
 *   • только токены темы `--dsw-alias-*`, без литеральных цветов;
 *   • никаких импортов пакетов `@deepseek-ai/dsh-client-*` — только React;
 *   • не писать в DOM вне своего компонента;
 *   • регистрация внутри `apply`, уборка через `ctx.effect`.
 *
 * Данные приходят с маршрута `/gds/api` того же процесса: страница ничего не
 * считает сама, иначе числа разошлись бы с `/sprint` и `/drift`.
 */

window.__ModuleLoader__.load({
  id: 'dsh-gds',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-gds'
    const API = '/gds/api'

    /** Локальные подписи. */
    const RU = {
      title: 'GDS: проект',
      pageTitle: 'Рабочая среда проекта',
      overview: 'Обзор',
      capabilities: 'Возможности',
      rules: 'Правила',
      models: 'Модели',
      stage: 'Этап',
      tasks: 'Задачи',
      done: 'готово',
      doing: 'в работе',
      todo: 'к работе',
      next: 'Следующая задача',
      noReady: 'Готовых задач нет: все ждут или заблокированы',
      alsoReady: 'ещё готовы',
      blockedTasks: 'заблокировано',
      dropped: 'отброшено',
      pending: 'Ждут решения',
      blockers: 'Что мешает',
      gaps: 'Чего не хватает',
      drift: 'Расхождения',
      noDrift: 'Расхождений нет',
      planUnavailable: 'Данные плана недоступны',
      errors: 'ошибок',
      warnings: 'предупреждений',
      errorsForms: ['ошибка', 'ошибки', 'ошибок'],
      warningsForms: ['предупреждение', 'предупреждения', 'предупреждений'],
      loading: 'Загрузка…',
      failed: 'Не удалось прочитать настройки',
      retry: 'Повторить',
      updatedAt: 'данные на',
      pageDisabled: 'Страница настроек выключена в настройках плагина',
      window: 'за 30 дней',
      never: 'ни разу',
      times: 'раз',
      timesForms: ['раз', 'раза', 'раз'],
      rarely: 'Редко использовались',
      usageOff: 'учёт выключен',
      usageOffHint: 'Учёт частоты выключен — данных за 30 дней нет, «не использовались» не определить',
      tools: 'Инструменты',
      skills: 'Навыки (скиллы)',
      plugins: 'Плагины',
      unused: 'Не использовались',
      denials: 'Сработавшие запреты',
      noDenials: 'Запреты не срабатывали',
      of: 'из',
      restart: 'Применится после перезапуска плагина',
      restartShort: 'после перезапуска',
      pendingRestart: 'Ждёт перезапуска',
      modules: 'Части плагина',
      rulesText: 'Правила',
      chars: 'символов',
      tokens: 'токенов',
      tokensHint: 'Токен — кусочек текста, которым меряют запрос к модели. Чем больше правил, тем дороже каждый запрос.',
      sprintHint: 'Спринт — отрезок работы, обычно на одну-две недели: что делаем сейчас и что уже готово.',
      guardsOffHint: 'Все запреты выключены — переключатели ниже ни на что не влияют',
      appliedNow: 'Применено сразу',
      appliedLater: 'Записано: применится после перезапуска плагина',
      appliesNow: 'действует сразу',
      toggleFailed: 'Не удалось переключить',
      resetTitle: 'Изменения на странице',
      changedOnPage: 'Отличается от настроек профиля',
      reset: 'Вернуть как было',
      resetDone: 'Все переключатели возвращены как было',
      director: 'директор',
      executor: 'исполнитель',
      reviewer: 'ревьюер',
      roles: 'Роли',
      local: 'локальная',
      cloud: 'облачная',
      localFirst: 'Локальная первой',
      sameAsExecutor: 'как исполнитель',
      server: 'Локальный сервер',
      serverDown: 'Локальный сервер не отвечает',
      noServerUrl: 'Адрес не задан',
      model: 'Модель',
      context: 'Контекст',
      contextHint: 'Контекст — память одного запроса. Когда она кончается, старые сообщения забываются.',
      on: 'вкл',
      off: 'выкл',
      presets: 'Состав агента',
      presetOk: 'готов',
      presetBroken: 'СЛОМАН',
      prompt: 'Правила в запросе к модели',
      promptHint: 'Эти правила агент получает при каждом запросе. Длинные правила делают каждый запрос дороже.',
      commands: 'Команды',
      godot: 'Godot-инструменты',
      docs: 'Документация',
    }

    const en = {
      title: 'GDS: project',
      pageTitle: 'Project workspace',
      overview: 'Overview',
      capabilities: 'Capabilities',
      rules: 'Rules',
      models: 'Models',
      stage: 'Stage',
      tasks: 'Tasks',
      done: 'done',
      doing: 'in progress',
      todo: 'to do',
      next: 'Next task',
      noReady: 'No ready tasks: all are waiting or blocked',
      alsoReady: 'also ready',
      blockedTasks: 'blocked',
      dropped: 'dropped',
      pending: 'Awaiting decision',
      blockers: 'What blocks',
      gaps: 'What is missing',
      drift: 'Drift',
      noDrift: 'No drift found',
      planUnavailable: 'Plan data unavailable',
      errors: 'errors',
      warnings: 'warnings',
      errorsForms: ['error', 'errors', 'errors'],
      warningsForms: ['warning', 'warnings', 'warnings'],
      loading: 'Loading…',
      failed: 'Could not read settings',
      retry: 'Retry',
      updatedAt: 'data as of',
      pageDisabled: 'The settings page is disabled in the plugin settings',
      window: 'in 30 days',
      never: 'never',
      times: 'times',
      timesForms: ['time', 'times', 'times'],
      rarely: 'Rarely used',
      usageOff: 'tracking off',
      usageOffHint: 'Usage tracking is off — no 30-day data, so "never used" cannot be determined',
      tools: 'Tools',
      skills: 'Skills',
      plugins: 'Plugins',
      unused: 'Never used',
      denials: 'Guards that fired',
      noDenials: 'No guards fired',
      of: 'of',
      restart: 'Applies after the plugin restarts',
      restartShort: 'after restart',
      pendingRestart: 'Awaiting restart',
      modules: 'Plugin parts',
      rulesText: 'Rules',
      chars: 'chars',
      tokens: 'tokens',
      tokensHint: 'A token is a piece of text used to measure a request to the model. More rules make every request more expensive.',
      sprintHint: 'A sprint is a stretch of work, usually one or two weeks: what we do now and what is already done.',
      guardsOffHint: 'All guards are off — the switches below change nothing',
      appliedNow: 'Applied immediately',
      appliedLater: 'Saved: applies after the plugin restarts',
      appliesNow: 'takes effect immediately',
      toggleFailed: 'Could not switch',
      resetTitle: 'Changes on this page',
      changedOnPage: 'Differs from the profile settings',
      reset: 'Reset to how it was',
      resetDone: 'All switches reset to how they were',
      director: 'director',
      executor: 'executor',
      reviewer: 'reviewer',
      roles: 'Roles',
      local: 'local',
      cloud: 'cloud',
      localFirst: 'Local first',
      sameAsExecutor: 'same as executor',
      server: 'Local server',
      serverDown: 'The local server is not responding',
      noServerUrl: 'No address configured',
      model: 'Model',
      context: 'Context',
      contextHint: 'Context is the memory of a single request. When it runs out, older messages are forgotten.',
      on: 'on',
      off: 'off',
      presets: 'Agent composition',
      presetOk: 'ready',
      presetBroken: 'BROKEN',
      prompt: 'Rules sent to the model',
      promptHint: 'The agent receives these rules on every request. Long rules make every request more expensive.',
      commands: 'Commands',
      godot: 'Godot tools',
      docs: 'Documentation',
    }

    // ── стили ────────────────────────────────────────────────────────────────
    // Только токены темы установленного DSH. Имена проверены по списку
    // токенов 0.2.2-rc.3: выдуманное имя молча уходит в fallback, и тогда
    // «только токены» превращается в «никакого оформления» — рамки цветом
    // текста, приглушённый текст неотличим от обычного, ошибка не красная.
    // Тест сверяет каждое имя со списком из установленного пакета.

    const C = {
      stroke: 'var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, currentColor))',
      fill: 'var(--dsw-alias-settings-card-fill, transparent)',
      border: 'var(--dsw-alias-border-l2, currentColor)',
      primary: 'var(--dsw-alias-label-primary, inherit)',
      secondary: 'var(--dsw-alias-label-secondary, inherit)',
      tertiary: 'var(--dsw-alias-label-tertiary, inherit)',
      error: 'var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary, inherit))',
      brand: 'var(--dsw-alias-brand-primary, currentColor)',
      radius: 'var(--dsw-radius-lg, 8px)',
    }

    const S = {
      root: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0', color: C.primary },
      tabs: { display: 'flex', gap: '4px', borderBottom: `1px solid ${C.border}` },
      tab: {
        appearance: 'none',
        background: 'none',
        border: 'none',
        borderBottom: '2px solid transparent',
        padding: '8px 12px',
        cursor: 'pointer',
        color: C.secondary,
        fontSize: '13px',
        fontFamily: 'inherit',
      },
      tabActive: {
        color: C.primary,
        borderBottomColor: C.brand,
        fontWeight: 500,
      },
      card: {
        border: `0.5px solid ${C.stroke}`,
        borderRadius: C.radius,
        background: C.fill,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      },
      cardTitle: {
        fontSize: '12px',
        fontWeight: 600,
        letterSpacing: '0.02em',
        textTransform: 'uppercase',
        color: C.secondary,
      },
      // Подсказка под заголовком карточки: объясняет слово, а не заменяет
      // его. Читается один раз и снимает вопрос «что такое токены».
      hint: {
        fontSize: '12px',
        lineHeight: 1.45,
        color: C.tertiary,
        marginTop: '-2px',
      },
      row: { display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px' },
      muted: { color: C.secondary, fontSize: '12px' },
      faint: { color: C.tertiary, fontSize: '12px' },
      list: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' },
      toggle: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        fontSize: '13px',
        cursor: 'pointer',
      },
      error: { color: C.error, fontSize: '13px' },
      notice: {
        border: `0.5px solid ${C.stroke}`,
        borderRadius: C.radius,
        background: C.fill,
        padding: '10px 12px',
        fontSize: '12px',
        color: C.secondary,
      },
      next: { fontSize: '15px', fontWeight: 600, color: C.primary },
      button: {
        appearance: 'none',
        border: `0.5px solid ${C.border}`,
        borderRadius: C.radius,
        background: C.fill,
        color: C.primary,
        padding: '6px 12px',
        fontSize: '13px',
        fontFamily: 'inherit',
        cursor: 'pointer',
      },
    }

    /**
     * Время в виде «12.12, 14:03».
     *
     * Полная ISO-строка с миллисекундами и Z занимает место и ничего не
     * сообщает: журнал смотрят, чтобы понять «когда примерно», а не
     * «в какую миллисекунду».
     */
    function shortTime(value) {
      if (typeof value !== 'string' || value === '') return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return value
      const two = (n) => String(n).padStart(2, '0')
      return `${two(date.getDate())}.${two(date.getMonth() + 1)}, ${two(date.getHours())}:${two(date.getMinutes())}`
    }

    /** Обрезает текст по границе слова, добавляя многоточие. */
    function clip(text, limit) {
      if (text.length <= limit) return text
      const cut = text.slice(0, limit)
      const space = cut.lastIndexOf(' ')
      return `${space > limit * 0.6 ? cut.slice(0, space) : cut}…`
    }

    /**
     * Карточка: заголовок, необязательная подсказка, содержимое.
     *
     * Подсказка нужна там, где в заголовке стоит слово, понятное не всем:
     * «токены», «контекст», «правила в запросе». Объяснение стоит рядом с
     * термином, а не в отдельном разделе справки, куда никто не заходит.
     */
    function card(title, children, hint) {
      return h(
        'div',
        { style: S.card },
        h('div', { style: S.cardTitle }, title),
        hint ? h('div', { style: S.hint }, hint) : null,
        children,
      )
    }

    function row(label, value) {
      return h('div', { style: S.row }, h('span', null, label), h('span', null, String(value)))
    }

    /**
     * Склонение по числу: «1 ошибка», «2 ошибки», «5 ошибок».
     *
     * Нужно, чтобы отчёт не писал «1 ошибок». Мелочь, но именно из таких
     * мелочей складывается впечатление, что интерфейс писали наспех.
     * `forms` — [одно, два, много]; в английском все три совпадают.
     */
    function plural(n, forms) {
      const value = Math.abs(Number(n) || 0)
      const mod100 = value % 100
      const mod10 = value % 10
      const [one, few, many] = forms
      if (mod100 >= 11 && mod100 <= 14) return `${value} ${many}`
      if (mod10 === 1) return `${value} ${one}`
      if (mod10 >= 2 && mod10 <= 4) return `${value} ${few}`
      return `${value} ${many}`
    }

    // ── вкладки ──────────────────────────────────────────────────────────────

    function Overview({ data, t }) {
      const sprint = data.sprint
      const drift = data.drift
      return h(
        'div',
        { style: S.root },
        // Заголовок проблем был «Расхождения», хотя это «план не прочитан».
        // Разные вещи должны называться по-разному.
        data.problems.length > 0
          ? card(t.planUnavailable, h('div', { style: S.list }, data.problems.map((item, i) => h('div', { key: i }, item))))
          : null,
        h(
          'div',
          { style: S.card },
          h('div', { style: S.cardTitle }, t.stage),
          h('div', { style: S.row }, h('span', null, data.stage === '' ? '—' : data.stage)),
        ),
        sprint === null
          ? null
          : card(
              t.tasks,
              h(                'div',
                { style: S.list },
                // Следующая задача — первым и заметным: это ответ на вопрос
                // «что делать», ради которого страницу и открывают.
                sprint.next === null
                  ? h('div', { style: S.muted }, t.noReady)
                  : h(
                      'div',
                      { style: S.list },
                      h('div', { style: S.faint }, t.next),
                      h('div', { style: S.next }, `${sprint.next.id} ${sprint.next.title}`),
                      sprint.readyTotal > 1
                        ? h('div', { style: S.faint }, `${t.alsoReady}: ${sprint.ready.slice(1).map((task) => task.id).join(', ')}`)
                        : null,
                    ),
                h('div', { style: S.row }, h('span', null, t.done), h('span', null, `${sprint.done} / ${sprint.active} (${sprint.percent}%)`)),
                sprint.dropped === 0
                  ? null
                  : h('div', { style: S.faint }, `${t.dropped}: ${sprint.dropped}`),
                h('div', { style: S.row }, h('span', null, t.doing), h('span', null, String(sprint.doing))),
                h('div', { style: S.row }, h('span', null, t.todo), h('span', null, String(sprint.todo))),
                sprint.blocked === 0
                  ? null
                  : h('div', { style: S.row }, h('span', null, t.blockedTasks), h('span', null, String(sprint.blocked))),
              ),
              // «Спринт» — слово из геймдева: отрезок работы с планом на
              // несколько недель. Человек вне индустрии его не знает.
              t.sprintHint,
            ),
        data.pending.length === 0
          ? null
          : card(
              `${t.pending}: ${data.pending.length}`,
              h(
                'div',
                { style: S.list },
                data.pending.map((item) =>
                  h('div', { key: item.id }, `${item.id} ${item.question}${item.depends === '' ? '' : ` — ${item.depends}`}`),
                ),
              ),
            ),
        data.blockers.length === 0
          ? null
          : card(
              `${t.blockers}: ${data.blockers.length}`,
              h(
                'div',
                { style: S.list },
                data.blockers.map((item) => h('div', { key: item.id }, `${item.id} ${item.title}`)),
              ),
            ),
        drift === null
          ? null
          : card(
              t.drift,
              drift.ok
                ? h('div', { style: S.muted }, t.noDrift)
                : h(
                    'div',
                    { style: S.list },
                    h('div', null, `${plural(drift.errors, t.errorsForms)}, ${plural(drift.warnings, t.warningsForms)}`),
                    drift.findings.slice(0, 6).map((item, i) =>
                      h('div', { key: i, style: S.muted }, `${item.where}: ${item.message}`),
                    ),
                  ),
            ),
        // Чего не хватает в проекте. Пустой список — это хорошая новость,
        // поэтому карточки нет вовсе: пустая карточка «пробелов нет» на
        // каждом открытии только занимает место.
        Array.isArray(data.gaps) && data.gaps.length > 0
          ? card(
              t.gaps,
              h(
                'div',
                { style: S.list },
                data.gaps.map((gap) =>
                  h(
                    'div',
                    { key: gap.file, style: S.list },
                    h('div', null, gap.title),
                    h('div', { style: S.faint }, gap.file),
                    h('div', { style: S.muted }, gap.why),
                  ),
                ),
              ),
            )
          : null,
      )
    }

    function Capabilities({ data, t, onToggle, busy }) {
      // Без учёта частоты все счётчики нулевые, и «ни разу» было бы
      // утверждением о ненужности, основанным на отсутствии данных.
      const usageOn = data.usageEnabled === true

      const group = (title, rows) =>
        card(
          title,
          rows.length === 0
            ? h('div', { style: S.muted }, '—')
            : h(
                'div',
                { style: S.list },
                rows.map((item) =>
                  h(
                    'div',
                    { key: item.name, style: S.row },
                    h('span', null, item.title),
                    h(
                      'span',
                      { style: S.muted },
                      !usageOn
                        ? t.usageOff
                        : item.window === 0
                          ? t.never
                          : plural(item.window, t.timesForms),
                    ),
                  ),
                ),
              ),
        )

      return h(
        'div',
        { style: S.root },
        usageOn
          ? null
          : h('div', { style: S.notice }, `${t.usageOffHint} (tools.trackUsage: true)`),
        // Модули: тумблеры, которые применяются при следующей активации.
        // Пометка обязательна — иначе тумблер выглядел бы мгновенным.
        card(
          t.modules,
          h(
            'div',
            { style: S.list },
            data.modules.map((row) =>
              h(
                'label',
                { key: row.scope, style: S.toggle },
                h('input', {
                  type: 'checkbox',
                  checked: row.enabled,
                  disabled: busy === `module:${row.scope}`,
                  onChange: (event) => onToggle(`module:${row.scope}`, event.target.checked),
                  style: { margin: 0 },
                }),
                h('span', null, row.title),
                h('span', { style: S.muted }, t.restartShort),
              ),
            ),
          ),
        ),
        data.pending.length === 0
          ? null
          : card(
              t.pendingRestart,
              h(
                'div',
                { style: S.list },
                // Человеческие названия, а не ключи конфигурации.
                data.pending.map((item) => {
                  const module = data.modules.find((row) => row.scope === item.scope)
                  return h(
                    'div',
                    { key: item.scope, style: S.muted },
                    `${module ? module.title : item.scope}: ${item.value ? t.on : t.off}`,
                  )
                }),
              ),
            ),
        usageOn && data.unused.length > 0
          ? card(`${t.unused}: ${data.unused.length}`, h('div', { style: S.muted }, data.unused.join(', ')))
          : null,
        usageOn && data.rarely.length > 0
          ? card(`${t.rarely}: ${data.rarely.length}`, h('div', { style: S.muted }, data.rarely.join(', ')))
          : null,
        group(t.tools, data.tools),
        group(t.skills, data.skills),
        data.plugins.length === 0
          ? null
          : card(
              t.plugins,
              h(
                'div',
                { style: S.list },
                data.plugins.map((item) =>
                  h(
                    'div',
                    { key: item.name, style: S.row },
                    h('span', null, item.name),
                    h('span', { style: S.muted }, item.enabled ? t.on : t.off),
                  ),
                ),
              ),
            ),
      )
    }

    function Rules({ data, t, onToggle, busy }) {
      return h(
        'div',
        { style: S.root },
        // Текст ядра: предпросмотр и счётчик. Размер секции промта прямо
        // влияет на цену каждого запроса, поэтому он виден, а не спрятан.
        card(
          `${t.rulesText} · ${data.rules.chars} ${t.chars} · ≈${data.rules.approxTokens} ${t.tokens}`,
          h('pre', {
            style: {
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: '12px',
              lineHeight: 1.5,
              color: C.secondary,
              maxHeight: '220px',
              overflow: 'auto',
            },
          }, data.rules.preview),
          // Что такое токен и почему размер правил важен — рядом со счётчиком,
          // а не в справке, куда никто не заходит.
          t.tokensHint,
        ),
        // Если модуль запретов выключен целиком, тумблеры ниже инертны:
        // ни одного guard в процессе нет. Сказать об этом обязательно —
        // иначе человек переключает и думает, что что-то произошло.
        data.guardsEnabled
          ? null
          : h('div', { style: S.notice }, `${t.guardsOffHint} (guards.enabled: true)`),
        card(
          t.rules,
          h(
            'div',
            { style: S.list },
            data.guards.map((row) =>
              h(
                'label',
                { key: row.key, style: S.toggle },
                h('input', {
                  type: 'checkbox',
                  checked: row.enabled,
                  disabled: busy === row.key || !data.guardsEnabled,
                  onChange: (event) => onToggle(row.key, event.target.checked),
                  style: { margin: 0 },
                }),
                h('span', null, row.title),
                h('span', { style: S.muted }, row.what),
              ),
            ),
          ),
        ),
        card(
          data.denials.length === 0 ? t.denials : `${t.denials}: ${data.denials.length}${data.denialsTotal > data.denials.length ? ` ${t.of} ${data.denialsTotal}` : ''}`,
          data.denials.length === 0
            ? h('div', { style: S.muted }, t.noDenials)
            : h(
                'div',
                { style: S.list },
                data.denials.slice(0, 10).map((entry, i) =>
                  h(
                    'div',
                    { key: i, style: S.muted },
                    `${shortTime(entry.at)} ${entry.tool ?? ''}: ${clip(String(entry.reason ?? ''), 80)}`,
                  ),
                ),
              ),
        ),
        card(
          t.restart,
          h(
            'div',
            { style: S.list },
            // Человеческие названия вместо ключей конфигурации.
            Object.entries(data.restartRequired).map(([key, why]) =>
              h('div', { key, style: S.muted }, `${t[key] ?? key} — ${why}`),
            ),
          ),
        ),
      )
    }

    function Models({ data, t, onToggle, busy, onReset, changed }) {
      return h(
        'div',
        { style: S.root },
        card(
          t.roles,
          h(
            'div',
            { style: S.list },
            data.roles.map((row) =>
              h(
                'div',
                { key: row.role, style: S.row },
                h('span', null, t[row.role] ?? row.role),
                h(
                  'span',
                  { style: S.muted },
                  `${row.model === '' ? '—' : row.model} · ${row.local ? t.local : t.cloud}${row.sameAsExecutor ? ` (${t.sameAsExecutor})` : ''}`,
                ),
              ),
            ),
          ),
        ),
        // Ручка переключения существовала на маршруте, но не в интерфейсе:
        // единственным способом оставалась команда /settings local.
        card(
          t.localFirst,
          h(
            'label',
            { style: S.toggle },
            h('input', {
              type: 'checkbox',
              checked: data.localFirst,
              disabled: busy === 'localFirst',
              onChange: (event) => onToggle('localFirst', event.target.checked),
              style: { margin: 0 },
            }),
            h('span', null, data.localFirst ? t.on : t.off),
            h('span', { style: S.muted }, t.appliesNow),
          ),
        ),
        card(
          t.server,
          h(
            'div',
            { style: S.list },
            h('div', { style: S.muted }, data.localBaseUrl === '' ? t.noServerUrl : data.localBaseUrl),
            data.server.up
              ? h(
                  'div',
                  { style: S.list },
                  h('div', { style: S.muted }, `${t.model}: ${data.server.model}`),
                  h('div', { style: S.muted }, `${t.context}: ${formatContext(data.server.context || data.localContext)}`),
                  // «Контекст» — слово из мира моделей. Объяснение стоит под
                  // значением: человек читает число и сразу понимает, что оно
                  // значит.
                  h('div', { style: S.hint }, t.contextHint),
                )
              : h('div', { style: S.muted }, t.serverDown),
          ),
        ),
        changed > 0
          ? card(
              t.resetTitle,
              h(
                'div',
                { style: S.list },
                h('div', { style: S.muted }, `${t.changedOnPage}: ${changed}`),
                h(
                  'button',
                  { type: 'button', style: S.button, onClick: onReset },
                  t.reset,
                ),
              ),
            )
          : null,
        data.presets.length === 0
          ? null
          : card(
              t.presets,
              h(
                'div',
                { style: S.list },
                data.presets.map((preset) =>
                  h(
                    'div',
                    { key: preset.id, style: S.list },
                    h(
                      'div',
                      { style: S.row },
                      h('span', null, preset.name),
                      preset.broken === ''
                        ? h('span', { style: S.muted }, t.presetOk)
                        : h('span', { style: S.error }, t.presetBroken),
                    ),
                    preset.description === ''
                      ? null
                      : h('div', { style: S.faint }, preset.description),
                    // Сломанный пресет молча даёт сессию без инструментов:
                    // причина должна быть видна, а не только отметка.
                    preset.broken === '' ? null : h('div', { style: S.error }, preset.broken),
                  ),
                ),
              ),
            ),
      )
    }

    /** Контекст в тысячах токенов: «128K» читается, «131072» — нет. */
    function formatContext(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '—'
      return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n)
    }

    // ── корневой компонент ───────────────────────────────────────────────────

    function Page({ t }) {
      const [tab, setTab] = React.useState('overview')
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [refreshing, setRefreshing] = React.useState(false)

      /**
       * Читает снимок.
       *
       * `quiet` — обновление без сброса экрана: после переключения тумблера
       * нельзя показывать «Загрузка…» вместо всей страницы. Снимок считает
       * расхождения по всем фрагментам документации и ждёт /health
       * локального сервера, так что мигание могло длиться секундами.
       */
      const load = React.useCallback((quiet) => {
        if (quiet === true) setRefreshing(true)
        else setState({ status: 'loading', data: null, error: '' })

        fetch(API, { headers: { accept: 'application/json' } })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((body) => {
            if (body.ok !== true) throw new Error(body.error ?? 'ответ без ok')
            setState({ status: 'ready', data: body.data, error: '' })
          })
          .catch((error) => {
            // При тихом обновлении старые данные остаются на экране, а ошибка
            // уходит в строку уведомления: терять показанное из-за сбоя
            // обновления незачем.
            if (quiet === true) {
              setNotice(`${t.failed}: ${error instanceof Error ? error.message : String(error)}`)
            } else {
              setState({ status: 'failed', data: null, error: error instanceof Error ? error.message : String(error) })
            }
          })
          .finally(() => setRefreshing(false))
      }, [t])

      React.useEffect(() => {
        load(false)
      }, [load])

      /**
       * Переключение флага.
       *
       * Ошибка больше не проглатывается: раньше `catch(() => load())`
       * оставлял человека с вернувшимся тумблером и без объяснения.
       */
      const toggle = React.useCallback((key, value) => {
        setBusy(key)
        setNotice('')
        fetch(`${API}/toggle`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, value }),
        })
          .then((response) => response.json())
          .then((body) => {
            if (body.ok !== true) throw new Error(body.error ?? 'отказ')
            setNotice(body.live === true ? t.appliedNow : t.appliedLater)
            load(true)
          })
          .catch((error) => {
            setNotice(`${t.toggleFailed}: ${error instanceof Error ? error.message : String(error)}`)
            load(true)
          })
          .finally(() => setBusy(''))
      }, [load, t])

      /** Возврат всех флагов к конфигурации профиля. */
      const reset = React.useCallback(() => {
        setBusy('reset')
        fetch(`${API}/reset`, { method: 'POST' })
          .then((response) => response.json())
          .then((body) => {
            if (body.ok !== true) throw new Error(body.error ?? 'отказ')
            setNotice(t.resetDone)
            load(true)
          })
          .catch((error) => setNotice(`${t.toggleFailed}: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => setBusy(''))
      }, [load, t])

      if (state.status === 'loading') {
        return h('div', { style: S.root }, h('div', { style: S.muted }, t.loading))
      }

      if (state.status === 'failed') {
        return h(
          'div',
          { style: S.root },
          h('div', { style: S.error }, `${t.failed}: ${state.error}`),
          h('button', { type: 'button', style: S.button, onClick: () => load(false) }, t.retry),
        )
      }

      const data = state.data

      // Страница выключена в конфигурации: маршрут отвечает всегда, поэтому
      // это не ошибка, а состояние с точным указанием, что включить.
      if (data.pageEnabled === false) {
        return h(
          'div',
          { style: S.root },
          h('div', { style: S.notice }, `${t.pageDisabled} — page.enabled: true в cordis.patch.yml профиля.`),
        )
      }

      const tabs = [
        ['overview', t.overview, () => h(Overview, { data: data.overview, t })],
        ['capabilities', t.capabilities, () => h(Capabilities, { data: data.capabilities, t, onToggle: toggle, busy })],
        ['rules', t.rules, () => h(Rules, { data: data.rules, t, onToggle: toggle, busy })],
        [
          'models',
          t.models,
          () =>
            h(Models, {
              data: data.models,
              t,
              onToggle: toggle,
              busy,
              onReset: reset,
              changed: (data.capabilities.pending ?? []).length,
            }),
        ],
      ]

      const current = tabs.find(([key]) => key === tab) ?? tabs[0]

      return h(
        'div',
        { style: S.root },
        h(
          'div',
          { style: S.row },
          h('span', { style: S.cardTitle }, t.pageTitle),
          h(
            'span',
            { style: S.faint },
            `${t.updatedAt}: ${shortTime(data.updated)}${refreshing ? ` · ${t.loading}` : ''}`,
          ),
        ),
        notice === ''
          ? null
          : h('div', { style: S.notice, role: 'status', 'aria-live': 'polite' }, notice),
        h(
          'div',
          { style: S.tabs, role: 'tablist' },
          tabs.map(([key, label]) =>
            h(
              'button',
              {
                key,
                type: 'button',
                role: 'tab',
                id: `era-tab-${key}`,
                'aria-selected': key === tab,
                'aria-controls': `era-panel-${key}`,
                tabIndex: key === tab ? 0 : -1,
                style: key === tab ? { ...S.tab, ...S.tabActive } : S.tab,
                onClick: () => setTab(key),
                // Стрелки и Home/End: паттерн вкладок APG. Без этого
                // клавиатурой переключаются только Tab-ом, а стрелки молчат.
                onKeyDown: (event) => {
                  const index = tabs.findIndex(([name]) => name === key)
                  let next = -1
                  if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
                  else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
                  else if (event.key === 'Home') next = 0
                  else if (event.key === 'End') next = tabs.length - 1
                  if (next < 0) return
                  event.preventDefault()
                  setTab(tabs[next][0])
                  const button = event.currentTarget?.parentElement?.children?.[next]
                  if (button !== undefined && typeof button.focus === 'function') button.focus()
                },
              },
              label,
            ),
          ),
        ),
        h(
          'div',
          {
            role: 'tabpanel',
            id: `era-panel-${current[0]}`,
            'aria-labelledby': `era-tab-${current[0]}`,
            style: S.root,
          },
          current[2](),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { ru: RU, en }),
          'dsh-gds: подписи страницы',
        )

        // Подписи читаются из словаря на каждый рендер: при смене языка
        // страница перерисовывается вместе с остальным интерфейсом.
        /**
         * Активный язык.
         *
         * `ctx.locale.current` не существует: у сервиса локали есть
         * `getSnapshot()`, где поле `active` — идентификатор языка. Раньше
         * здесь стоял несуществующий метод, из-за чего английский словарь
         * был мёртвым кодом, а страница всегда говорила по-русски.
         */
        const activeLocale = () => {
          try {
            const snapshot = ctx.locale.getSnapshot?.()
            const active = snapshot?.active
            return typeof active === 'string' ? active : 'ru'
          } catch {
            return 'ru'
          }
        }

        // Подписи читаются из словаря на каждый рендер: при смене языка
        // страница перерисовывается вместе с остальным интерфейсом.
        const t = new Proxy({}, {
          get(_target, key) {
            const table = activeLocale() === 'en' ? en : RU
            return table[key] ?? RU[key] ?? String(key)
          },
        })

        ctx.effect(
          () =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: 'gds',
                  order: 70,
                  label: () => (activeLocale() === 'en' ? en.title : RU.title),
                  locale: NS,
                },
                function EraSection() {
                  return h(Page, { t })
                },
              ),
            ),
          'dsh-gds: страница настроек',
        )

        // Иконка раздела: без неё оболочка рисует шестерёнку по умолчанию,
        // и раздел не отличается от служебных.
        ctx.effect(
          () =>
            ctx.slots.inject('settings.section.icon', () =>
              ctx.slots.register(
                {
                  name: 'settings.section.icon',
                  id: 'gds',
                  order: 70,
                  label: () => RU.title,
                  locale: NS,
                },
                function EraIcon({ size }) {
                  const edge = typeof size === 'number' ? size : 20
                  return h(
                    'svg',
                    {
                      viewBox: '0 0 24 24',
                      width: edge,
                      height: edge,
                      fill: 'none',
                      stroke: 'currentColor',
                      strokeWidth: 1.6,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                      'aria-hidden': true,
                      focusable: false,
                    },
                    h('path', { d: 'M4 19V7l5 4 5-8 5 8-5 4v4z' }),
                  )
                },
              ),
            ),
          'dsh-gds: иконка раздела',
        )
      },
    }
  },
})
