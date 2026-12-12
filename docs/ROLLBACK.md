# Откат установки плагина

Возвращает профиль DSH в состояние «без `dsh-gds`». Пакет, журнал и файлы
проекта остаются на месте — их убирают отдельно и осознанно.

## Как откатить

```pwsh
# 1. Посмотреть, что будет убрано (ничего не пишет):
node "E:\dsh-gds\tools\gds-rollback.mjs" --check

# 2. Откатить:
node "E:\dsh-gds\tools\gds-rollback.mjs" --restore

# 3. Перезапустить DSH: профиль перечитывается без плагина.
```

Другой профиль или другая установка:

```pwsh
node "E:\dsh-gds\tools\gds-rollback.mjs" --restore --profile desktop --home C:\Users\fark\.dsh
```

## Что именно убирается

| Файл | Что уходит |
|---|---|
| `profiles/<имя>/package.json` | `dependencies["dsh-gds"]` |
| `profiles/<имя>/package.json` | `dsh.profile.bundles[]`: строка `dsh-gds` |
| `profiles/<имя>/cordis.patch.yml` | блок `- id: dsh-gds` (настройки плагина) |
| `profiles/<имя>/cordis.patch.yml` | блок `- id: preset-era`, если он там есть |

## Почему откат точечный, а не «вернуть копию файла»

Соблазн простой: снять копию `package.json` до установки и положить её
обратно. Но между установкой и откатом профиль меняется — добавляются
плагины, правится модель, настраивается тема. Восстановление старой копии
молча сотрёт всё это: откат одной вещи станет потерей пяти.

Поэтому откат убирает **ровно свои строки**, а чужие оставляет как были —
включая добавленные после установки. Это проверено тестом
`stripPackageJson: правки, сделанные после установки, не теряются`.

Патч `cordis.patch.yml` правится **на уровне текста**, а не разбором и
сборкой заново: иначе пропали бы комментарии, то есть объяснения, зачем эти
строки стоят.

## Что остаётся намеренно

| Что | Почему |
|---|---|
| пакет `E:\dsh-gds` | отдельный git-репозиторий с историей; решение обратимо, пока он на месте |
| `$DSH_HOME/state/dsh-gds/` | журнал работы, решения, учёт частоты — пригодится и после отката |
| файлы проекта | рабочая папка к плагину не относится |
| другие плагины профиля | даже добавленные после установки `dsh-gds` |

## Копия профиля до отката

Перед изменением оба файла копируются в
`$DSH_HOME/state/dsh-gds/rollback/` с отметкой времени. Вернуть плагин
можно, скопировав их обратно:

```pwsh
$b = "$env:DSH_HOME\state\dsh-gds\rollback"
$p = "$env:DSH_HOME\profiles\desktop"
Copy-Item (Get-ChildItem $b -Filter "package.json.before-rollback-*" | Select-Object -Last 1).FullName "$p\package.json" -Force
Copy-Item (Get-ChildItem $b -Filter "cordis.patch.yml.before-rollback-*" | Select-Object -Last 1).FullName "$p\cordis.patch.yml" -Force
```

Проверено: после такого восстановления `--check` снова показывает три
строки к удалению, то есть цикл обратим.

## Почему это инструмент, а не команда `/rollback`

Команда живёт внутри плагина. Отдавать удаление самого себя команде — значит
сделать ошибку в один клик необратимой: команду можно вызвать случайно, а
откат меняет файл, от которого зависит запуск DSH. Инструмент требует
отдельного действия в терминале и `--check` перед `--restore`.

## Прогон на копии профиля

Проверка выполнена на копии профиля, не на живом:

```pwsh
$tmp = "$env:TEMP\gds-rollback-test"
New-Item -ItemType Directory "$tmp\profiles\desktop-copy" -Force
Copy-Item "$env:DSH_HOME\profiles\desktop\package.json" "$tmp\profiles\desktop-copy\"
Copy-Item "$env:DSH_HOME\profiles\desktop\cordis.patch.yml" "$tmp\profiles\desktop-copy\"
node "E:\dsh-gds\tools\gds-rollback.mjs" --restore --home $tmp --profile desktop-copy
```

Результат: 16 строк патча → 15, шапка с комментариями цела, `package.json`
разбирается, 9 чужих плагинов остались, копии легли в тестовый `home`, а не
в живой `$DSH_HOME`.
