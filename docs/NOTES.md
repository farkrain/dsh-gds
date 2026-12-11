# Заметки по API DSH (проверено по исходникам установленной версии)

Версия DSH: 0.2.2-rc.3. Источник — `app.asar`, читается `tools/asar-peek.mjs`
и `tools/asar-lines.mjs`.

## Задача 2 ТЗ: типы для маски и guards

### ToolRestriction

`dsh-tools/src/contracts.ts:395`

```ts
export interface ToolRestriction {
  readonly allow?: readonly string[]   // остаются только эти
  readonly deny?: readonly string[]    // эти убираются
}
```

### restrict()

`dsh-tools/src/index.ts:162`

```ts
restrict(filter: ToolRestriction): () => void
```

Ограничения, все подтверждены кодом:

| Условие | Поведение |
|---|---|
| Глобальный контекст | **бросает**: `requires a scoped context (agent.ctx)` — глобальная маска скрыла бы инструменты у всех агентов |
| Ни `allow`, ни `deny` | **бросает**: no-op |
| Имя `run_code` | **бросает**: это транспорт PTC-режима |
| Неизвестное имя | **бросает**, перечисляя известные: `known global tools: ...` |

Возвращает disposer, снимающий ограничение.
Ограничения пересекаются; регистрации в том же scope остаются видимыми.

### ToolGuard

`dsh-tools/src/contracts.ts:410`

```ts
export type ToolGuard = (execution: Readonly<ToolExecution>) => string | ToolGuardDenial | undefined

export interface ToolGuardDenial {
  readonly reason: string       // текст для модели
  readonly info?: ToolErrorInfo // структурированная идентичность ошибки
}
```

`undefined` — вызов разрешён. Строка или объект — отказ. У guard нет «разрешить»,
поэтому порядок слушателей не может отменить отказ.

### ToolExecution — что видит guard

`dsh-tools/src/contracts.ts:175–225`

| Поле | Тип | Нужно нам |
|---|---|---|
| `callId` | `ToolCallId` | — |
| `rootCallId` | `ToolCallId` | — |
| `name` | `string` | **да**: имя инструмента |
| `schema` | `ToolSchema?` | — |
| `arguments` | `unknown` | **да**: аргументы вызова |
| `agent` | `Agent?` | да, для scope |
| `signal` | `AbortSignal` | — |
| `token` | `ToolExecutionToken` | — |

**Вывод: guard видит и имя, и аргументы.** Значит G1, G3, G4, G5, G6 реализуются
прямо, без переноса в `tools/pre-execute`.

### Где живёт guard

`dsh-tools/src/index.ts:384` — `guard()` регистрирует в **вызывающем** scope.
Проверка при вызове (`checkGuards`, строка 393):

```ts
for (const layer of [this.guards.global, ...this.guards.chainLayers(exec.agent)])
```

Глобальный слой проверяется **всегда**, до слоёв агента. Значит guard,
зарегистрированный на контексте плагина (не на `agent.ctx`), действует на всех
агентов. Это и нужно.

### agent.ctx

`dsh-agent/src/runtime-types.ts:203`

```ts
readonly ctx: Context
```

«Agent-scoped context; its contributions are agent-local, unwind on disposal,
and reject registration afterward.»

`agent/created` — последовательное событие (`ctx.serial`), отдаётся как
`{ agent, source, signal? }` (`dsh-agent/src/index.ts:564`).
Регистрировать ограничение нужно **внутри** обработчика: после dispose
контекст отклоняет регистрации.

## Следствия для реализации

1. Маска — только в `agent/created`, на `agent.ctx`.
2. Guards — на контексте плагина, глобально.
3. Список `deny` из конфига может содержать опечатку: `restrict()` бросит.
   Плагин обязан пережить это — применяем список целиком, при ошибке по одному.
4. `run_code` в `deny` попадёт в ошибку — фильтруем заранее.
