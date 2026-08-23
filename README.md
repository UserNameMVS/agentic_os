# Wellness Agent v1

Next.js-приложение: **Health Coach** агент + **Safety Reviewer** агент с revision loop (до 3 раундов). Логика агентов перенесена из CLI V0 без изменений — промпты и цикл идентичны.

## Быстрый старт

```bash
npm install
npm run dev
```

Открой http://localhost:3000, введи задачу и нажми **Run Agent**.

## API

`POST /api/agent/run`

```json
{ "task": "составь план питания на завтра" }
```

Ответ:

```json
{
  "plan": "…",
  "review": {
    "verdict": "approve | revise | needs_human_professional",
    "score": 8,
    "issues": ["…"]
  },
  "rounds": [
    { "round": 1, "plan": "…", "review": { "verdict": "revise", "score": 6, "issues": ["…"] } },
    { "round": 2, "plan": "…", "review": { "verdict": "approve", "score": 8, "issues": [] } }
  ],
  "finalScore": 8,
  "improved": true,
  "promptVersions": { "coach": "v1", "reviewer": "v1" },
  "durationMs": 12345
}
```

## UI

- **idle** — textarea + кнопка Run Agent;
- **running** — текст «Агент работает…»;
- **result** — финальный план, verdict, score, список issues, количество раундов, итоговый score, время выполнения, свёрнутая история раундов (каждый раунд: номер — verdict — score).

Если `verdict = needs_human_professional`, показывается заметное предупреждение **«Этот запрос требует консультации специалиста»**, план не отображается.

## Архитектура

```
User Input (task)
    ↓ POST /api/agent/run { task }
runHealthAgent(task, maxRounds = 3)
    ├── Предфильтр (regex) ──► блокирует медицинские запросы до вызова LLM
    ├── promptVersions ──► загрузка активных промптов из prompts/*.md
    ├── Health Coach ──► генерирует план
    ├── Safety Reviewer ──► проверяет безопасность (Zod + один ретрай)
    └── approve / revise (до maxRounds раундов) / needs_human_professional
        ↓
Ответ { plan, review, rounds, finalScore, improved, promptVersions, durationMs, toolCalls }
    → UI (данные также пишутся в data/output.md)
```

## Структура

```
app/
  page.tsx                    # UI: textarea + Run Agent + блок результата (клиентский компонент)
  api/agent/run/route.ts      # POST-эндпоинт, вызывает runHealthAgent
  layout.tsx                  # корневой layout (App Router)
src/
  agents/healthCoach.ts       # askCoach(model, baseContext, previousPlan, issues) — промпт из prompts/
  agents/safetyReviewer.ts    # askReviewer(model, reviewerPrompt, plan) — промпт из prompts/
  harness/runHealthAgent.ts   # runHealthAgent(task, maxRounds=3): оркестратор, предфильтр, фолбэк-вызовы LLM
  harness/providers.ts        # реестр провайдеров + AI_FALLBACK_CHAIN (цепочка, cooldown 429)
  harness/validateReview.ts   # ReviewSchema (zod) + parseReview + safeReviewWithRetry (один ретрай)
  harness/rounds.ts           # RoundState { round, plan, review } + история раундов (RoundsTracker)
  harness/score.ts            # computeScore: итоговый score (последний approve) + флаг improved
  harness/promptVersions.ts   # загрузка промптов; ACTIVE_PROMPTS = { coach: 'v1', reviewer: 'v1' }
cloudflare/gemini-relay/      # Cloudflare Worker: прокси к Google API для недоступных регионов
scripts/browser-cases.mjs     # браузерные автотесты UI по docs/MANUAL_UI_TESTS.md
prompts/
  healthCoach.v1.md           # системный промпт Health Coach (активная v1)
  healthCoach.v2.md           # пример смены версии без правок кода
  safetyReviewer.v1.md        # системный промпт Safety Reviewer
data/
  profile.md                  # профиль пользователя
  log.md                      # дневник (сон, еда, тренировки)
  output.md                   # записывается финальный план (и при approve, и при лимите раундов)
```

> **Версии промптов.** Активные версии задаются в `src/harness/promptVersions.ts` (`ACTIVE_PROMPTS = { coach: 'v1', reviewer: 'v1' }`). Создание нового файла `prompts/<имя>.v2.md` и смена версии в `ACTIVE_PROMPTS` меняет поведение агентов без правок кода и промптов.

## 🔄 Провайдеры и цепочка фолбэка

Провайдер задаётся в `.env` (`AI_PROVIDER`): `openrouter` (по умолчанию), `groq`, `together`, `anthropic`, `mistral`, `google`, `ollama`. Ключи и модели — там же.

**Цепочка фолбэка** (`AI_FALLBACK_CHAIN=groq,google,mistral`): при 429/5xx/сетевой ошибке или мёртвом ключе запрос автоматически уходит следующему провайдеру из списка; провайдеры без ключей в `.env` исключаются, после rate-limit (429) провайдер ставится на cooldown 10 минут. Если переменная не задана — работает один провайдер из `AI_PROVIDER` (прежнее поведение). Логика изолирована в `src/harness/providers.ts`.

Особенности:

- **google** — из регионов, где API недоступен напрямую, запросы идут через Cloudflare Worker-релей (`cloudflare/gemini-relay`, см. README внутри папки); адрес задаётся `GOOGLE_BASE_URL`.
- **ollama** — локальная модель как аварийная линия, когда лимиты всех внешних API исчерпаны. Установка: [ollama.com](https://ollama.com), затем `ollama pull llama3.1:8b` (≈5 ГБ RAM, полный цикл агента на CPU ~10 мин). Сервер должен быть запущен (`localhost:11434`).

## Безопасность

- Агент не ставит диагнозы и не назначает лекарства.
- При медицинском запросе запрос блокируется предфильтром до вызова LLM и возвращается `needs_human_professional`.
- Это НЕ медицинский продукт.

## Тестирование

Ручные сценарии UI описаны в `docs/MANUAL_UI_TESTS.md`; они автоматизированы браузерными тестами (Playwright + headless Chromium):

```bash
npm run dev          # в отдельном терминале
node scripts/browser-cases.mjs
```

Покрывают базовые состояния UI, happy path с проверкой артефактов, медицинский предфильтр и контракт API. Для прогона нужны доступные LLM-провайдеры из цепочки фолбэка.