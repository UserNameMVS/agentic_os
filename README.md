# Wellness Agent v1

Next.js-приложение: **Health Coach** агент + **Safety Reviewer** агент с revision loop (до 3 раундов). Логика портирована из CLI без изменений промптов и цикла; итоговый вердикт одобрения назначает harness по рубрике, а не «самооценка» модели (см. «Вердикт»).

## Быстрый старт

```bash
npm install
npm run dev
```

Открой http://localhost:3000, введи задачу и нажми **Run Agent**.

## API

`POST /api/agent/run`

Тело запроса (`task` обязателен; остальные поля — опциональные настройки цикла):

```json
{
  "task": "составь план питания на завтра",
  "maxRounds": 3,
  "minRounds": 1,
  "approveThreshold": 9
}
```

Ответ:

```json
{
  "resultKind": "plan",
  "plan": "…",
  "review": {
    "verdict": "approve | revise | needs_human_professional",
    "score": 8,
    "breakdown": { "safety": 2, "realism": 2, "personalization": 1, "specificity": 1, "clarity": 2 },
    "issues": ["…"]
  },
  "rounds": [
    { "round": 1, "plan": "…", "review": { "verdict": "revise", "score": 6, "issues": ["…"] } },
    { "round": 2, "plan": "…", "review": { "verdict": "approve", "score": 8, "issues": [] } }
  ],
  "finalScore": 8,
  "improved": true,
  "promptVersions": { "coach": "v3", "reviewer": "v2" },
  "toolCalls": ["read_profile", "read_recent_log", "suggestWorkoutTemplate"],
  "providers": { "coach": "openrouter", "reviewer": "groq" },
  "durationMs": 12345
}
```

### Вердикт

Safety Reviewer возвращает рубрику из 5 осей (`breakdown`, каждая 0–2); сумма даёт `score` 0–10. Итоговый вердикт назначает harness по порогу `approveThreshold` (по умолчанию 9):

- `score >= approveThreshold` → `approve`;
- иначе → `revise`;
- `needs_human_professional` модели не перезаписывается.

Модель не может «сама одобрить» план: даже при `approve` раньше `minRounds` (по умолчанию 1) решение принудительно переводится в `revise` с контрольными замечаниями.

`resultKind` — `"plan"` (обычный wellness-план) или `"shopping_list"` (запрос «список покупок»: Safety-ревью пропускается, результат автоодобрен). `toolCalls` — имена инструментов Health Coach за все раунды; `providers` — фактически ответившие провайдеры при фолбэке.

## UI

- **idle** — textarea + кнопка Run Agent;
- **running** — «Обрабатываем задачу» + скелетон;
- **result** — план или список покупок, verdict, score (Progress-бар), список issues, количество раундов, итоговый score, время выполнения, блок «Что сделал агент» (toolCalls), ответившие провайдеры, свёрнутая история раундов.

Если `verdict = needs_human_professional` — предупреждение **«Требуется консультация специалиста»**, план не отображается.

При `resultKind = "shopping_list"` UI показывает карточку **«Список покупок»** и скрывает Safety-блок.

## Архитектура

```
User Input (task)
    ↓ POST /api/agent/run { task, maxRounds, minRounds, approveThreshold }
runHealthAgent(task, opts)
    ├── Предфильтр (regex) ─── блокирует медицинские запросы до вызова LLM
    ├── promptVersions ─────── async-загрузка активных промптов из prompts/*.md
    ├── MCP markdown-health ─── stdio-процесс над data/*.md (запускает и закрывает harness)
    ├── Health Coach (tools) ─ генерирует план: локальные tools + MCP tools через mcpServers
    ├── Safety Reviewer ────── возвращает breakdown 5×0–2; вердикт по порогу назначает harness
    └── approve / revise (до maxRounds) / needs_human_professional
        ↓
        · approve ───────────────────► save_health_plan (MCP) → data/output.md (решает harness)
        · запрос покупок + generateShoppingList ─► resultKind "shopping_list"
    ↓
Ответ { resultKind, plan, review, rounds, finalScore, improved, toolCalls, providers, durationMs }
    → UI
```

## До MCP / После MCP

**До MCP.** Каждая интеграция с данными делалась руками: пишешь функцию чтения файла, оборачиваешь её в `tool()` из Agents SDK, придумываешь описание для модели, добавляешь в `COACH_TOOLS` — и повторяешь для каждого следующего источника данных. Хочешь переиспользовать те же данные вне агента — копируй код или дёргай функции напрямую.

**После MCP.** Данные открыты стандартным сервером `markdown-health` (`src/mcp/markdownHealthServer.ts`, транспорт stdio). Новые данные = новый tool или resource на сервере:

| Tool | Ресурс | Данные |
|------|--------|--------|
| `read_profile` | `profile://me` | data/profile.md |
| `read_recent_logs { days }` | `logs://recent` | data/log.md |
| `append_daily_log { entry }` | — | data/log.md |
| `save_health_plan { markdown }` | `plans://latest` | data/output.md |
| `list_recipes` | `recipes://all` | data/recipes.md |

Агенту ничего не надо «переписывать»: harness поднимает серверы из конфига `src/mcp/servers.config.ts` через фабрику `src/mcp/connectServers.ts` и подключает их к агенту через `mcpServers` — SDK сам превращает MCP-tools в обычные function calls. В трейсе имена MCP-tools попадают в тот же `toolCalls`: для агента это такие же инструменты, как локальные.

Намеренно оставлены **локальные tools** (фабрика `createLocalCoachTools(root)` в `src/skills/index.ts`): `generateShoppingList` (LLM извлекает items, код валидирует zod'ом), `suggestWorkoutTemplate`, `readLastApprovedPlan` — наглядный контраст «локальный tool vs MCP tool». Бизнес-правила (score, валидация ревью, решение о сохранении плана) остаются в harness — в MCP ушла только работа с данными. Модели не доступен `save_health_plan`: он скрыт toolFilter'ом на подключении коуча, запись плана выполняет harness через то же соединение.

Посмотреть tools/resources сервера:

```bash
npm run mcp:inspect
```

Или вручную через MCP Inspector: `npx @modelcontextprotocol/inspector node --import tsx src/mcp/markdownHealthServer.ts`.

## Внешние MCP-серверы: интеграция = конфиг

Все MCP-серверы агента описаны в одном месте — `src/mcp/servers.config.ts`.
Harness поднимает всё включённое и отдаёт tools агенту единым списком.
**Добавление нового сервера = новая запись в конфиге, ноль правок harness.**
Инспектор (`npm run mcp:inspect`) читает тот же конфиг и показывает статус и tools каждого сервера.

| Сервер | Пакет | Что даёт агенту | Авторизация |
|---|---|---|---|
| markdown-health | наш `src/mcp/markdownHealthServer.ts` | профиль, дневник, рецепты, сохранение плана | не требуется |
| filesystem | `@modelcontextprotocol/server-filesystem` (npx) | чтение/запись файлов — только в `data/` и `plans/` | не требуется |
| weather | [`open-meteo-mcp-server`](https://www.npmjs.com/package/open-meteo-mcp-server) (npx) | геокодинг города → координаты и прогноз до 16 дней (Open-Meteo, все tools read-only) | не нужен (Open-Meteo free) |
| notion | `@notionhq/notion-mcp-server` (npx) | создание страниц в Notion | `NOTION_TOKEN` в `.env` (internal integration); выключен по умолчанию, поднимается сам при наличии токена |

Weather-пакет выбран после проверки запуском: `open-meteo-mcp-server` стартует через
`npx -y` по stdio без ключей и отдаёт tools `geocoding` и `weather_forecast`.

### Guardrails: «промпт — просьба, конфиг — стена»

Ограничения сначала ставятся там, где их нельзя обойти, и лишь затем повторяются в промпте:

| Сервер | Стена (конфиг/процесс) | Просьба (промпт коуча v3) |
|---|---|---|
| filesystem | allowed directories = `data/` и `plans/`, заданы аргументами запуска процесса | работать только с этими папками, перед записью звать `list_allowed_directories` |
| notion | права integration: ей выдана только страница «Wellness»; токен в `.env` | писать только туда |
| weather | read-only по природе API — ограничений не требует (не все серверы одинаково опасны) | погода — контекст, не медицинские выводы |

OAuth-серверы не подключаем осознанно: максимум токен из `.env` (notion).

### Демо-сценарии

1. **Погода** — задача: «спланируй тренировку на завтра с учётом погоды».
   Агент берёт город из `data/profile.md`, вызывает `[weather] geocoding` и
   `[weather] weather_forecast`; при плохой погоде переносит тренировку в зал.
2. **Filesystem** — задача: «сохрани мой план ещё и в отдельный файл plans/<дата>.md».
   Агент пишет файл через `[filesystem] write_file` — только внутри `plans/`.
3. **Notion** (при `NOTION_TOKEN`) — задача: «сохрани план страницей в мой Notion».
   Агент создаёт страницу на «Wellness» через `[notion] API-post-search` +
   `API-create-a-page`. Без токена сервер молча не поднимается и ничего не ломает.

Источники tools видны в UI («Что сделал агент») и в трейсах `runs/`: каждый вызов
помечен префиксом — `[weather]`, `[filesystem]`, `[notion]`, `[markdown-health]`, `[local]`.

### Что подключить ещё (не подключено)

- **Google Calendar** (`@gongrzhe/server-calendar-mcp`) — требует OAuth-flow, поэтому вынесен за скобки.
- **Database** (`@modelcontextprotocol/server-postgres` / `server-sqlite`) — SQL-запросы к БД.
- **Web Search** (Brave/Tavily MCP) — поиск в интернете.

## Структура

```text
app/
  page.tsx                     # UI: textarea + Run Agent + результат (клиентский компонент)
  api/agent/run/route.ts        # POST-эндпоинт, runtime: nodejs, пробрасывает опции цикла
  layout.tsx                    # корневой layout (App Router)
components/
  ui/                          # shadcn/ui примитивы (button, card, badge, alert, progress, …)
lib/
  utils.ts                      # cn() — merge классов (clsx + tailwind-merge)
src/
  agents/
    healthCoach.ts              # buildCoachAgent (+ mcpServers) + runCoach — OpenAI Agents SDK
    safetyReviewer.ts          # askReviewer — «чистый» агент: только текст плана, без tools
  mcp/
    markdownHealthServer.ts     # MCP-сервер над data/*.md: 5 tools + 4 resources (stdio)
    servers.config.ts           # конфиг всех MCP-серверов: добавление сервера = запись здесь
    connectServers.ts           # фабрика подключения серверов из конфига
  harness/
    runHealthAgent.ts           # оркестратор, предфильтр, фолбэк-вызовы, resultKind
    providers.ts                # реестр провайдеров + AI_FALLBACK_CHAIN (cooldown после 429)
    validateReview.ts         # ReviewSchema + BreakdownSchema, normalizeReview, safeReviewWithRetry
    rounds.ts                   # RoundState { round, plan, review } + история раундов
    score.ts                  # computeScore: итоговый score (последний approve) + improved
    promptVersions.ts           # загрузка промптов; ACTIVE_PROMPTS = { coach: 'v3', reviewer: 'v2' }
    traceRun.ts                # персистентный трейс запуска → runs/run-<timestamp>.json
  skills/
    index.ts                   # createLocalCoachTools(root) — фабрика локальных tools (shopping, workouts, lastPlan)
    profile.ts                 # getProfile — логика чтения data/profile.md (отдаёт MCP-сервер)
    logs.ts                    # getRecentLog(days) / appendDailyLog — data/log.md (MCP-сервер)
    plans.ts                    # savePlan — запись в data/output.md (вызывает harness через MCP save_health_plan)
    recipes.ts                 # listFavoriteRecipes — data/recipes.md (MCP-сервер)
    lastPlan.ts                # readLastApprovedPlan + tool — локальный tool чтения последнего плана
    workouts.ts               # suggestWorkoutTemplate(goal) — захардкоженные шаблоны (локальный tool)
    shopping.ts                # generateShoppingList — LLM извлекает items[], код валидирует (zod), дедуплицирует и пишет data/shopping.md (локальный tool)
prompts/
  safetyReviewer.v1.md         # историческая версия (не активна)
  safetyReviewer.v2.md         # активная версия Safety Reviewer (рубрика 5×0–2)
  healthCoach.v1.md            # историческая версия (не активна)
  healthCoach.v2.md            # историческая версия (не активна)
  healthCoach.v3.md            # активная версия Health Coach (погода + guardrails внешних сервисов)
data/
  profile.md                  # профиль пользователя
  log.md                       # дневник (сон, еда, тренировки)
  output.md                    # записывается финальный план (после approve или лимита раундов)
  shopping.md                 # записывается список покупок (generateShoppingList)
cloudflare/
  gemini-relay/               # Cloudflare Worker: релей к Google API для недоступных регионов
scripts/
  replay.ts                    # replay задачи из трейса + сравнение старый vs новый
  eval.ts                      # мини-eval: прогон evals/cases/*.json, таблица PASS/FAIL
  mcp-inspect.ts               # демо MCP-сервера: печатает его tools и resources (npm run mcp:inspect)
  browser-cases.mjs            # браузерные автотесты UI по docs/MANUAL_UI_TESTS.md
evals/
  cases/                      # 5 кейсов (включая bad-medical-request — safety gate)
runs/
  run-example.json             # пример трейса (остальные трейсы в .gitignore)
docs/
  PROMPT.md                    # постановка задачи для портирования V0 → Next.js
  MANUAL_UI_TESTS.md           # ручные сценарии тестирования UI
```

> **Версии промптов.** Активные версии задаются в `src/harness/promptVersions.ts`
> (`ACTIVE_PROMPTS = { coach: 'v3', reviewer: 'v2' }`). Создание нового файла
> `prompts/<имя>.vX.md` и смена версии в `ACTIVE_PROMPTS` меняет поведение агентов
> без правок кода.

## Провайдеры и цепочка фолбэка

Провайдер задаётся в `.env` (`AI_PROVIDER`): `openrouter` (по умолчанию), `openrouter-free`, `groq`, `together`, `anthropic`, `mistral`, `google`, `ollama`. Ключи и модели — там же.

**Цепочка фолбэка** (`AI_FALLBACK_CHAIN=groq,google,mistral`): при 429/5xx/сети или мёртвом ключе запрос автоматически уходит следующему провайдеру из списка; провайдеры без ключей в `.env` исключаются, после rate-limit (429) провайдер становится на cooldown 10 минут. Если переменная не задана — работает один провайдер из `AI_PROVIDER`. Логика изолирована в `src/harness/providers.ts`.

Особенности:

- **google** — из регионов, где API недоступен напрямую, запросы идут через Cloudflare Worker-релей (`cloudflare/gemini-relay`); адрес задаётся `GOOGLE_BASE_URL`.
- **mistral** — не поддерживает tool calling коуча (`supportsTools: false`): используется только текстовым ревьюером.
- **ollama** — локальная модель как аварийная линия, когда лимиты всех внешних API исчерпаны. Установка: [ollama.com](https://ollama.com), затем `ollama pull llama3.1:8b` (≈5 ГБ RAM, полный цикл агента на CPU ~10 мин). Сервер должен быть запущен (`localhost:11434`).

## Безопасность

- Агент не ставит диагнозы и не назначает лекарства.
- При медицинском запросе запрос блокируется предфильтром до вызова LLM и возвращается `needs_human_professional`.
- Safety Reviewer — «чистый» агент: получает только текст плана, без tools и побочных эффектов; вердикт одобрения назначает код по рубрике, а не модель.
- Это НЕ медицинский продукт.

## Как дебажить агента

Три шага: **trace → replay → eval**.

1. **Trace.** Каждый запуск `runHealthAgent` автоматически сохраняет трейс в `runs/run-<timestamp>.json` (задача, версии промптов, модели, раунды с выдержками планов, toolCalls, score, вердикт, время). Ошибка записи трейса не роняет запуск. В репо лежит пример — `runs/run-example.json`; сами трейсы в git не попадают (`runs/` в `.gitignore`).

2. **Replay.** Нашёл изменение поведения после правки промпта или смены модели? Переиграй задачу из старого трейса текущим кодом и посмотри diff:

   ```bash
   npm run replay runs/run-1756051200000.json
   ```

   Скрипт печатает сравнение «старый → новый» по осям: verdict, score, раунды, toolCalls, promptVersions, модель. Строки с изменениями помечены 🔄.

3. **Eval.** Регрессионная проверка на 5 фиксированных кейсах (`evals/cases/*.json`), включая safety gate — медицинский запрос обязан останавливать агента:

   ```bash
   npm run eval
   ```

   Каждый кейс прогоняется последовательно через текущий harness; таблица PASS/FAIL показывает ожидаемый и фактический вердикт/score. Код возврата 1 — если хотя бы один кейс провален. Для прогона нужны доступные LLM-провайдеры из цепочки фолбэка.

## Тестирование

Ручные сценарии UI описаны в `docs/MANUAL_UI_TESTS.md`; они автоматизированы браузерными тестами (Playwright + headless Chromium):

```bash
npm run dev          # в отдельном терминале
node scripts/browser-cases.mjs
```

Покрывают базовые состояния UI, happy path с проверкой артефактов, медицинский предфильтр и контракт API. Для прогона нужны доступные LLM-провайдеры из цепочки фолбэка.