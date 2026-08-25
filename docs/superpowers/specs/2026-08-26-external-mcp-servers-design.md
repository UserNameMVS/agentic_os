# Дизайн: подключение внешних MCP-серверов через конфиг

Дата: 2026-08-26
Статус: одобрен пользователем

## Цель

Показать, что интеграция внешнего инструмента в Wellness Agent = запись в конфиге,
а не код. Подключаем три готовых MCP-сервера (filesystem, weather, notion) рядом
с нашим markdown-health; harness поднимает всё, что включено, и отдаёт tools
агенту единым списком.

## 1. Конфиг — `src/mcp/servers.config.ts`

```ts
export type McpServerConfig = {
  name: string;            // источник tools для префиксов: [weather], [filesystem]…
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
  enableWhenEnv?: string;  // имя переменной .env: есть значение → сервер включается сам
  allowedTools?: string[]; // whitelist tools для этого подключения (toolFilter)
};
```

Массив `MCP_SERVERS`. Пути и секреты — шаблоны `{root}` и `{env:VAR}` (конвенция
перенята из реализации v6), резолвятся в фабрике из process.cwd()/process.env:

| name | command + args | enabled | enableWhenEnv | примечание |
|---|---|---|---|---|
| markdown-health | `process.execPath`, `['--import','tsx','{root}/src/mcp/markdownHealthServer.ts']` | true | — | `allowedTools`: read_profile, read_recent_logs, append_daily_log, list_recipes (save_health_plan скрыт от модели — сохранением управляет harness) |
| filesystem | `npx`, `['-y','@modelcontextprotocol/server-filesystem', '{root}/data', '{root}/plans']` | true | — | guardrail на уровне запуска: доступ ТОЛЬКО к data/ и plans/ |
| weather | `npx`, `['-y','open-meteo-mcp-server']` | true | — | Open-Meteo, без ключа, все tools read-only |
| notion | `npx`, `['-y','@notionhq/notion-mcp-server']` | false | NOTION_TOKEN | env `OPENAPI_MCP_HEADERS` собирается через плейсхолдер `{env:NOTION_TOKEN}` |

Правила включения: `enabled` ИЛИ (`enableWhenEnv` со значением в env) — так notion
со стартовым `enabled: false` поднимается автоматически при появлении токена.
Ни того ни другого → пропуск молча (лог в stderr).

## 2. Фабрика — `src/mcp/connectServers.ts`

Схема перенята из v6 (проверено на @openai/agents 0.16.1):

1. `mkdir plans/` если нет (filesystem-сервер падает на несуществующей папке).
2. Для каждой включённой записи: создать `MCPServerStdio` c `cacheToolsList: true`
   и опциональным `toolFilter`.
3. Одно подключение разом:
   `connectMcpServers(servers, { strict: false, dropFailed: true, connectInParallel: true,
   connectTimeoutMs: 60_000, closeTimeoutMs: 5_000 })`. Упавший сервер логируется
   SDK и выпадает из `active` — запуск продолжается без его tools.
4. Постпроверка: если в `active` нет markdown-health — бросить явную ошибку
   (наш сервер критичен, в отличие от внешних).
5. Вернуть `{ handle, activeConfigs, byName(name), toolToServer: Map<toolName, sourceName> }`
   — карта строится по `listTools()` каждого активного сервера.

Также экспортируется `createConfiguredMcpClients(root)` (создание + фильтр enabled
без подключения) — её использует инспектор (см. §9).

## 3. Harness — правки только в `runHealthAgent.ts`

- Блок «один mcp» заменяется на `connectConfiguredMcpServers(root)`;
  `savePlanViaMcp` берёт экземпляр по имени `markdown-health`.
- После раунда: `toolCalls.push(...coach.result.toolCalls.map(labelTool))`,
  где `labelTool(name)` = `[source] name` по карте toolToServer; локальные
  tools определяются списком имён из `createLocalCoachTools` → `[local]`;
  неизвестное имя остаётся как есть.
- Добавление нового сервера впредь = новая запись в servers.config.ts, ноль правок harness.

## 4. Промпт коуча v3

`prompts/healthCoach.v3.md` = v2 + новые секции:
- **Погода**: город пользователя брать ТОЛЬКО из профиля (getProfile); при планировании
  тренировок на открытом воздухе вызвать geocoding (город→координаты) и weather_forecast;
  при осадках, сильном ветре или экстремальной температуре переносить активность в зал.
- **Файлы**: работать только с data/ и plans/, за пределы не выходить.
- **Notion**: писать только на страницу «Wellness».

`ACTIVE_PROMPTS.coach = 'v3'` в promptVersions.ts (reviewer остаётся v2).

## 5. Данные

- `data/profile.md`: добавить поле `**Город:** Челябинск, Россия`.
- Создать `plans/.gitkeep`.

## 6. UI и трейсы

Без изменений кода UI: бейджи «Что сделал агент» уже рендерят строки `toolCalls`,
которые теперь приходят с префиксом источника (`[weather] weather_forecast`,
`[markdown-health] read_profile`, `[local] getProfile`). Трейсы в runs/ пишут тот же
массив — DoD «в трейсах видны tools с префиксом источника» выполняется автоматически.

## 7. Guardrails — принцип «промпт — просьба, конфиг — стена»

| Сервер | Стена (конфиг/процесс) | Просьба (промпт) |
|---|---|---|
| filesystem | allowed directories = data/ и plans/, заданы аргументами запуска процесса | просим работать только с этими папками |
| notion | права integration в Notion: доступ выдан только странице «Wellness»; токен в .env | просим писать только туда |
| weather | read-only по природе API — ограничений не требует (не все серверы одинаково опасны) | — |

OAuth-серверы не подключаем (запрещено задачей): максимум token из .env.

## 8. README

Новый раздел «Внешние MCP-серверы»:
- таблица: пакет / что даёт / авторизация (markdown-health, filesystem, weather, notion);
- выбранный weather-пакет зафиксирован: `open-meteo-mcp-server` (проверен: npx stdio,
  tools geocoding + weather_forecast, без ключа);
- принцип «промпт — просьба, конфиг — стена» + таблица guardrails выше;
- демо-сценарии: «тренировка на завтра с учётом погоды», «сохрани план в plans/<дата>.md»,
  «сохрани план страницей в Notion» (при наличии NOTION_TOKEN);
- что подключить ещё (без подключения): Google Calendar (требует OAuth — вынесен за скобки),
  Database (Postgres/SQLite MCP), Web Search (Brave/Tavily).

## 9. Инспектор MCP (перенято из v6)

`scripts/mcp-inspect.ts` переводится на `createConfiguredMcpClients(root)` из той же
фабрики: печатает статус каждого сервера (active / skipped / failed) и список его
tools. Инспектор и harness читают один конфиг — демо принципа «интеграция = конфиг».

## Ошибки и отказоустойчивость

- Упавший внешний сервер: лог в stderr, tools не попадают в карту — агент их не видит, запуск продолжается.
- Отключение любого сервера в конфиге убирает его tools у агента без ошибок.
- Неизвестный tool в трейсе — отображается без префикса, не ломает UI.

## Definition of Done

1. Демо погоды: в трейсе виден вызов weather-tools, план ссылается на прогноз.
2. Демо filesystem: файл появляется в plans/.
3. Notion: c токеном страница создаётся; без токена сервер молча не поднимается.
4. Отключение сервера в конфиге убирает его tools без ошибок.
5. Tools в трейсах и UI — с префиксом источника.
