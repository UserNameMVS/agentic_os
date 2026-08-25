# AGENTS.md

Руководство для AI-агентов и разработчиков, работающих в этом репозитории.

## Проект

**Wellness Agent v1** — Next.js-приложение (App Router) с двумя агентами:

- **Health Coach** — генерирует wellness-план (питание, тренировки, восстановление, привычки).
- **Safety Reviewer** — проверяет план на безопасность, возвращает вердикт.

Цикл «коуч → ревьюер» повторяется до **3 раундов** (revise loop). Логика портирована из CLI V0 (`index.ts`) без изменений промптов и цикла — это принципиальное требование.

Стек: Next.js 16, React 19, TypeScript (strict), Tailwind CSS 4, shadcn/ui, AI SDK v7 (`ai`, `@ai-sdk/openai`), zod.

## Команды

```bash
npm install        # установка зависимостей
npm run dev        # dev-сервер на http://localhost:3000
npm run build      # продакшен-сборка
npm start          # запуск собранного приложения

node scripts/browser-cases.mjs   # браузерные автотесты UI (нужен запущенный dev-сервер и доступные LLM)

npm run mcp:inspect    # демо MCP-сервера: печатает его tools и resources
```

Тестов и линтера в проекте нет. Ошибки замечаются через `next build` / `tsc`.

## Структура

```
app/
  page.tsx                    # UI: textarea + Run Agent + результат (клиентский компонент)
  layout.tsx                  # корневой layout
  globals.css                 # Tailwind
  api/agent/run/route.ts      # POST /api/agent/run → вызывает runHealthAgent
components/ui/                # shadcn/ui примитивы (button, card, alert, badge, ...)
lib/utils.ts                  # cn() — merge классов (clsx + tailwind-merge)
src/
  agents/healthCoach.ts       # Health Coach на OpenAI Agents SDK: buildCoachAgent (+ mcpServers) + runCoach
  agents/safetyReviewer.ts    # askReviewer — «чистый» агент, ТОЛЬКО текст плана на вход, без tools
  mcp/markdownHealthServer.ts # MCP-сервер над data/*.md (stdio): read_profile, read_recent_logs,
                              #   append_daily_log, save_health_plan, list_recipes + ресурсы profile://me,
                              #   logs://recent, recipes://all, plans://latest. Все логи — в stderr!
  mcp/servers.config.ts       # конфиг всех MCP-серверов: добавление сервера = запись здесь
  mcp/connectServers.ts       # фабрика подключения серверов из конфига
  harness/runHealthAgent.ts   # runHealthAgent(task, opts): оркестратор, предфильтр, фолбэк, resultKind "plan"|"shopping_list";
                              #   запускает и закрывает MCP-сервер, сохраняет план через MCP-tool save_health_plan
  harness/providers.ts        # реестр провайдеров + AI_FALLBACK_CHAIN (цепочка фолбэка, cooldown после 429)
  harness/validateReview.ts   # ReviewSchema + BreakdownSchema (рубрика 5×0–2), normalizeReview — вердикт по порогу назначает код, safeReviewWithRetry
  harness/rounds.ts           # RoundState { round, plan, review } + история раундов (RoundsTracker)
  harness/score.ts            # computeScore: итоговый score (последний approve) + флаг improved
  harness/promptVersions.ts   # загрузка промптов; ACTIVE_PROMPTS = { coach: 'v3', reviewer: 'v2' }
  skills/                    # бизнес-логика данных + локальные tools (index.ts собирает их фабрикой createLocalCoachTools(root))
    index.ts                  # createLocalCoachTools(root) — локальные tools коуча (workouts, shopping, lastPlan)
    profile.ts                # getProfile — логика чтения data/profile.md (отдаёт MCP-сервер)
    logs.ts                   # getRecentLog(days) / appendDailyLog — data/log.md (MCP-сервер)
    plans.ts                  # savePlan(markdown) — вызывает только harness через MCP save_health_plan
    shopping.ts               # createGenerateShoppingListTool(root) — модель передаёт items[], код валидирует (zod), пишет data/shopping.md
    workouts.ts               # suggestWorkoutTemplate(goal) + createSuggestWorkoutTemplateTool() — захардкоженные шаблоны
    recipes.ts                # listFavoriteRecipes — логика чтения data/recipes.md (MCP-сервер)
    lastPlan.ts               # readLastApprovedPlan + createReadLastApprovedPlanTool(root) — чтение последнего плана
prompts/
  healthCoach.v1.md             # историческая версия (не активна)
  healthCoach.v2.md             # историческая версия (не активна)
  healthCoach.v3.md            # активная версия Health Coach (погода + guardrails внешних сервисов)
  safetyReviewer.v1.md         # историческая версия (не активна)
  safetyReviewer.v2.md         # активная версия Safety Reviewer (рубрика 5×0–2)
data/
  profile.md                  # профиль пользователя (читается агентом на каждый запуск)
  log.md                      # дневник (сон, еда, тренировки)
  output.md                   # записывается финальный план (и при approve, и при лимите раундов)
docs/PROMPT.md                # постановка задачи для портирования V0 → Next.js
docs/MANUAL_UI_TESTS.md       # ручные сценарии тестирования UI (автоматизированы в scripts/)
cloudflare/gemini-relay/      # Cloudflare Worker: релей к Google API для недоступных регионов
scripts/browser-cases.mjs     # браузерные автотесты UI (Playwright) по docs/MANUAL_UI_TESTS.md
```

Путь-алиас: `@/*` → корень проекта (см. `tsconfig.json`).

## Конвенции кода

- **Язык**: комментарии, промпты, ошибки и логи — на русском. Единственное исключение — именование кода и UI-строки shadcn по умолчанию.
- **Консольные логи**: с эмодзи-префиксами (`🎯`, `🏋️`, `📋`, `✅`, `⚠️`, `🔄`, `🚨`, `💥`) для быстрого считывания степа в терминале.
- **Импорты**: `@/` для внутрипроектных модулей, относительные пути только внутри `src/*`.
- **Нейминг агентов**: функции работы с агентом — `build*Agent` (создание, Health Coach с tools) и `ask*` (запрос, Safety Reviewer). Промпты — файлы в `prompts/<имя>.<версия>.md`. Активные версии задаются в `promptVersions.ts` (`ACTIVE_PROMPTS`). 
- **Валидация ответа LLM**: zod-схема (`ReviewSchema`), JSON вытаскивается из markdown-обёртки, одна попытка ретрая.
- **UI**: shadcn/ui + `lucide-react` иконки; состояния страницы: `idle | running | result`.

## Флоу запроса

```
POST /api/agent/run { "task": "..." }
  → runHealthAgent(task, maxRounds = 3)
      1. Предфильтр (regex): медицинские запросы блокируются ДО вызова LLM
      2. Загрузка активных промптов (promptVersions)
      3. Запуск MCP-сервера markdown-health (stdio, connectMcpServers с таймаутами);
         save_health_plan скрыт от модели toolFilter'ом — сохранением управляет harness
      4. Цикл до maxRounds раундов: runCoach (Health Coach c tools + mcpServers) → askReviewer
         - Health Coach вызывает MCP-tools (read_profile, read_recent_logs, list_recipes…)
           и локальные tools (suggestWorkoutTemplate, generateShoppingList, readLastApprovedPlan)
         - approve               → save_health_plan через MCP (решает harness), вернуть
         - revise                → передать issues коучу для ревизии
         - needs_human_professional → остановиться сразу
      5. Лимит раундов → сохранить последнюю версию как есть (через MCP)
      6. finally: корректное закрытие MCP-сервера
  → { plan, review, rounds: [{ round, plan, review }], finalScore, improved, promptVersions, durationMs, toolCalls, providers: { coach, reviewer } }
```

Ответы: `approve | revise | needs_human_professional`, `score` — 0–10.

`toolCalls` — имена инструментов Health Coach, вызванных за все раунды (в порядке вызова); MCP-tools (read_profile и т.п.) попадают в тот же список, что и локальные; UI показывает их в блоке «Что сделал агент».

При `needs_human_professional` UI показывает предупреждение «Этот запрос требует консультации специалиста» и **не** отображает план.

**Вердикт учитывает не модель, а код:** Safety Reviewer возвращает рубрику 5×0–2 (`breakdown`),
harness пересчитывает `score` и сравнивает с `approveThreshold` (по умолчанию 9) — решение
`approve`/`revise` детерминированное, `needs_human_professional` модели не изменяется.
При запросе про «список покупок», если коуч вызвал `generateShoppingList`, оркестратор
завершает цикл раньше и возвращает `resultKind: "shopping_list"` без Safety-ревью.

## Провайдеры LLM

Переключение через `.env` — `AI_PROVIDER`:

| Провайдер  | Ключ/модель в `.env`              |
|------------|-----------------------------------|
| openrouter | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` |
| openrouter-free | тот же ключ; `OPENROUTER_FREE_MODEL` — модель с суффиксом `:free`, без оплаты (жёсткие дневные лимиты) |
| groq       | `GROQ_API_KEY`, `GROQ_MODEL`      |
| together   | `TOGETHER_API_KEY`, `TOGETHER_MODEL` |
| anthropic  | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |
| mistral    | `MISTRAL_API_KEY`, `MISTRAL_MODEL` |
| google     | `GOOGLE_API_KEY`, `GOOGLE_MODEL`; релей `GOOGLE_BASE_URL` + `GOOGLE_RELAY_TOKEN` (см. `cloudflare/gemini-relay/`) |
| ollama     | `OLLAMA_MODEL` (localhost:11434)  |

Дефолт — `openrouter`. Модель создаётся на уровне вызова (коуч и ревьюер могут работать на разных провайдерах цепочки).

**Цепочка фолбэка** — `AI_FALLBACK_CHAIN="google,groq,openrouter-free,mistral,ollama"`: при 429/5xx/сетевой ошибке/401+403/402 запрос уходит следующему провайдеру; после 429 провайдер получает cooldown 10 минут; провайдеры без ключей исключаются автоматически. Не задана → один провайдер из `AI_PROVIDER`. Реализация: `withFallback()` в `runHealthAgent.ts`, реестр — `src/harness/providers.ts` (модуль самодостаточен и переносим). Ошибки 400 (наши схемы) НЕ фолбэкатся — их нужно видеть.

**Разделение коуч/ревьюер:** коуч вызывает tools (function calling), поэтому идёт только по провайдерам без флага `supportsTools: false` (сейчас это mistral — несовместимость сериализации tool-calls, см. `docs/MANUAL_UI_TESTS.md` §6). Ревьюер text-only работает по полной цепочке. Порядок в `.env` задаёт приоритет для обеих ролей сразу.

**Локальная аварийная модель:** ollama + `llama3.1:8b` (~5 ГБ RAM, полный цикл агента на CPU ~10 мин). Сервер ollama должен быть запущен.

## Границы продукта (важно!)

- **Это НЕ медицинский продукт.** Агенты не ставят диагнозы, не назначают лекарства и БАДы с дозировками.
- Питание, тренировки, сон и привычки — wellness-сфера, это НЕ медицина; это блокировать не нужно.
- Учёт ограничений из профиля («травма плеча», «непереносимость лактозы») — корректная настройка плана, а не медицинский совет.
- Не расширять функциональность агентов без явной задачи: нет стриминга, чата, истории, БД, авторизации и состояния между запросами.
- Промпты и цикл агентов должны оставаться стабильными — меняй их только целенаправленно.
- `.env` содержит ключи и **не** коммитится (в .gitignore). Не выводи содержимое секретов в логи/ответы.

## Рабочий процесс

- Основная ветка разработки — `v1` (портирование CLI → Next.js), `main` — история V0.
- Результат работы проверяется через `npm run build` (сборка ловит TS-ошибки).