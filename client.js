/**
 * Клиентская часть страницы настроек dsh-era.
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
 * Данные приходят с маршрута `/era/api` того же процесса: страница ничего не
 * считает сама, иначе числа разошлись бы с `/sprint` и `/drift`.
 */

window.__ModuleLoader__.load({
  id: 'dsh-era',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-era'
    const API = '/era/api'

    /** Локальные подписи. */
    const RU = {
      title: 'Проект',
      overview: 'Обзор',
      capabilities: 'Возможности',
      rules: 'Правила',
      models: 'Модели',
      stage: 'Этап',
      tasks: 'Задачи',
      done: 'готово',
      doing: 'в работе',
      todo: 'к работе',
      next: 'Следующая',
      pending: 'Ждут решения',
      blockers: 'Блокеры',
      drift: 'Расхождения',
      noDrift: 'Расхождений нет',
      errors: 'ошибок',
      warnings: 'предупреждений',
      errorsForms: ['ошибка', 'ошибки', 'ошибок'],
      warningsForms: ['предупреждение', 'предупреждения', 'предупреждений'],
      loading: 'Загрузка…',
      failed: 'Не удалось прочитать настройки',
      retry: 'Повторить',
      window: 'за 30 дней',
      never: 'ни разу',
      times: 'раз',
      tools: 'Инструменты',
      skills: 'Скиллы',
      plugins: 'Плагины',
      unused: 'Не использовались',
      denials: 'Отказы guards',
      noDenials: 'Отказов не было',
      restart: 'Применится после перезагрузки плагина',
      restartShort: 'после перезагрузки',
      pendingRestart: 'Ждёт перезагрузки',
      modules: 'Модули',
      rulesText: 'Ядро правил',
      chars: 'символов',
      tokens: 'токенов',
      director: 'директор',
      executor: 'исполнитель',
      reviewer: 'ревьюер',
      local: 'локальная',
      cloud: 'облачная',
      localFirst: 'Локальная первой',
      server: 'Локальный сервер',
      on: 'вкл',
      off: 'выкл',
    }

    const en = {
      title: 'Project',
      overview: 'Overview',
      capabilities: 'Capabilities',
      rules: 'Rules',
      models: 'Models',
      stage: 'Stage',
      tasks: 'Tasks',
      done: 'done',
      doing: 'in progress',
      todo: 'to do',
      next: 'Next',
      pending: 'Awaiting decision',
      blockers: 'Blockers',
      drift: 'Drift',
      noDrift: 'No drift found',
      errors: 'errors',
      warnings: 'warnings',
      errorsForms: ['error', 'errors', 'errors'],
      warningsForms: ['warning', 'warnings', 'warnings'],
      loading: 'Loading…',
      failed: 'Could not read settings',
      retry: 'Retry',
      window: 'in 30 days',
      never: 'never',
      times: 'times',
      tools: 'Tools',
      skills: 'Skills',
      plugins: 'Plugins',
      unused: 'Never used',
      denials: 'Guard denials',
      noDenials: 'No denials',
      restart: 'Applies after the plugin reloads',
      restartShort: 'after reload',
      pendingRestart: 'Awaiting reload',
      modules: 'Modules',
      rulesText: 'Core rules',
      chars: 'chars',
      tokens: 'tokens',
      director: 'director',
      executor: 'executor',
      reviewer: 'reviewer',
      local: 'local',
      cloud: 'cloud',
      localFirst: 'Local first',
      server: 'Local server',
      on: 'on',
      off: 'off',
    }

    // ── стили ────────────────────────────────────────────────────────────────
    // Только токены темы: литеральные цвета сломали бы тёмную тему.

    const S = {
      root: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0' },
      tabs: { display: 'flex', gap: '4px', borderBottom: '1px solid var(--dsw-alias-border-subtle, currentColor)' },
      tab: {
        appearance: 'none',
        background: 'none',
        border: 'none',
        borderBottom: '2px solid transparent',
        padding: '8px 12px',
        cursor: 'pointer',
        color: 'var(--dsw-alias-text-secondary, inherit)',
        fontSize: '13px',
        fontFamily: 'inherit',
      },
      tabActive: {
        color: 'var(--dsw-alias-text-primary, inherit)',
        borderBottomColor: 'var(--dsw-alias-accent, currentColor)',
        fontWeight: 500,
      },
      card: {
        border: '1px solid var(--dsw-alias-border-subtle, currentColor)',
        borderRadius: '8px',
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
        color: 'var(--dsw-alias-text-secondary, inherit)',
      },
      row: { display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px' },
      muted: { color: 'var(--dsw-alias-text-secondary, inherit)', fontSize: '12px' },
      list: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' },
      toggle: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        fontSize: '13px',
        cursor: 'pointer',
      },
      switch: {
        appearance: 'none',
        width: '32px',
        height: '18px',
        borderRadius: '9px',
        border: '1px solid var(--dsw-alias-border-subtle, currentColor)',
        background: 'var(--dsw-alias-surface-raised, transparent)',
        position: 'relative',
        cursor: 'pointer',
        flex: '0 0 auto',
      },
      error: { color: 'var(--dsw-alias-text-danger, inherit)', fontSize: '13px' },
    }

    function card(title, children) {
      return h('div', { style: S.card }, h('div', { style: S.cardTitle }, title), children)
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
        data.problems.length > 0
          ? card(t.drift, h('div', { style: S.list }, data.problems.map((item, i) => h('div', { key: i }, item))))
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
              h(
                'div',
                { style: S.list },
                h('div', { style: S.row }, h('span', null, t.done), h('span', null, `${sprint.done} / ${sprint.tasks} (${sprint.percent}%)`)),
                h('div', { style: S.row }, h('span', null, t.doing), h('span', null, String(sprint.doing))),
                h('div', { style: S.row }, h('span', null, t.todo), h('span', null, String(sprint.todo))),
                sprint.next === null
                  ? null
                  : h('div', { style: S.muted }, `${t.next}: ${sprint.next.id} ${sprint.next.title}`),
              ),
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
      )
    }

    function Capabilities({ data, t, onToggle, busy }) {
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
                    h('span', { style: S.muted }, item.window === 0 ? t.never : `${item.window} ${t.times} · ${t.window}`),
                  ),
                ),
              ),
        )

      return h(
        'div',
        { style: S.root },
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
                data.pending.map((item) =>
                  h('div', { key: item.scope, style: S.muted }, `${item.scope}: ${item.value ? t.on : t.off}`),
                ),
              ),
            ),
        data.unused.length === 0 ? null : card(`${t.unused}: ${data.unused.length}`, h('div', { style: S.muted }, data.unused.join(', '))),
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
                  h('div', { key: item.name, style: S.row }, h('span', null, item.name), h('span', { style: S.muted }, item.enabled ? t.on : t.off)),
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
              color: 'var(--dsw-alias-text-secondary, inherit)',
              maxHeight: '220px',
              overflow: 'auto',
            },
          }, data.rules.preview),
        ),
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
                  disabled: busy === row.key,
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
          `${t.denials}: ${data.denials.length}`,
          data.denials.length === 0
            ? h('div', { style: S.muted }, t.noDenials)
            : h(
                'div',
                { style: S.list },
                data.denials.slice(0, 10).map((entry, i) =>
                  h('div', { key: i, style: S.muted }, `${entry.at ?? ''} ${entry.tool ?? ''}: ${String(entry.reason ?? '').slice(0, 80)}`),
                ),
              ),
        ),
        card(
          t.restart,
          h(
            'div',
            { style: S.list },
            Object.entries(data.restartRequired).map(([key, why]) =>
              h('div', { key, style: S.muted }, `${key} — ${why}`),
            ),
          ),
        ),
      )
    }

    function Models({ data, t }) {
      return h(
        'div',
        { style: S.root },
        card(
          t.title,
          h(
            'div',
            { style: S.list },
            data.roles.map((row) =>
              h(
                'div',
                { key: row.role, style: S.row },
                h('span', null, t[row.role] ?? row.role),
                h('span', { style: S.muted }, `${row.model === '' ? '—' : row.model} · ${row.local ? t.local : t.cloud}${row.sameAsExecutor ? ' (=)' : ''}`),
              ),
            ),
          ),
        ),
        card(
          t.localFirst,
          h('div', { style: S.list }, h('div', null, data.localFirst ? t.on : t.off)),
        ),
        card(
          t.server,
          h(
            'div',
            { style: S.list },
            h('div', { style: S.muted }, data.localBaseUrl === '' ? '—' : data.localBaseUrl),
            h('div', { style: S.muted }, data.server.up ? `${data.server.model} · ${data.server.context}` : String(data.server.error ?? '')),
          ),
        ),
      )
    }

    // ── корневой компонент ───────────────────────────────────────────────────

    function Page({ t }) {
      const [tab, setTab] = React.useState('overview')
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [busy, setBusy] = React.useState('')

      const load = React.useCallback(() => {
        setState({ status: 'loading', data: null, error: '' })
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
            setState({ status: 'failed', data: null, error: error instanceof Error ? error.message : String(error) })
          })
      }, [])

      React.useEffect(load, [load])

      const toggle = React.useCallback((key, value) => {
        setBusy(key)
        fetch(`${API}/toggle`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, value }),
        })
          .then((response) => response.json())
          .then((body) => {
            if (body.ok !== true) throw new Error(body.error ?? 'отказ')
            // После переключения перечитываем снимок: страница должна
            // показывать то же, что теперь действует, а не своё мнение.
            load()
          })
          .catch(() => load())
          .finally(() => setBusy(''))
      }, [load])
      if (state.status === 'loading') {
        return h('div', { style: S.root }, h('div', { style: S.muted }, t.loading))
      }

      if (state.status === 'failed') {
        return h(
          'div',
          { style: S.root },
          h('div', { style: S.error }, `${t.failed}: ${state.error}`),
          h('button', { type: 'button', onClick: load }, t.retry),
        )
      }

      const data = state.data
      const tabs = [
        ['overview', t.overview, () => h(Overview, { data: data.overview, t })],
        ['capabilities', t.capabilities, () => h(Capabilities, { data: data.capabilities, t, onToggle: toggle, busy })],
        ['rules', t.rules, () => h(Rules, { data: data.rules, t, onToggle: toggle, busy })],
        ['models', t.models, () => h(Models, { data: data.models, t, onToggle: toggle, busy })],
      ]

      const current = tabs.find(([key]) => key === tab) ?? tabs[0]

      return h(
        'div',
        { style: S.root },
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
                'aria-selected': key === tab,
                style: key === tab ? { ...S.tab, ...S.tabActive } : S.tab,
                onClick: () => setTab(key),
              },
              label,
            ),
          ),
        ),
        current[2](),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { ru: RU, en }),
          'dsh-era: подписи страницы',
        )

        // Подписи читаются из словаря на каждый рендер: при смене языка
        // страница перерисовывается вместе с остальным интерфейсом.
        const t = new Proxy({}, {
          get(_target, key) {
            const dict = ctx.locale.current?.() ?? 'ru'
            const table = dict === 'en' ? en : RU
            return table[key] ?? RU[key] ?? String(key)
          },
        })

        ctx.effect(
          () =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: 'era',
                  order: 70,
                  label: () => (ctx.locale.current?.() === 'en' ? en.title : RU.title),
                  locale: NS,
                },
                function EraSection() {
                  return h(Page, { t })
                },
              ),
            ),
          'dsh-era: страница настроек',
        )
      },
    }
  },
})
