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
  "rounds": 2
}
```

## UI

- **idle** — textarea + кнопка Run Agent;
- **running** — текст «Агент работает…»;
- **result** — финальный план, verdict, score, список issues, количество раундов.

Если `verdict = needs_human_professional`, показывается заметное предупреждение **«Этот запрос требует консультации специалиста»**, план не отображается.

## Архитектура

```
User Input (task)
    ↓ POST /api/agent/run { task }
runHealthAgent(task)
    ├── Предфильтр (regex) ──► блокирует медицинские запросы до вызова LLM
    ├── Health Coach ──► генерирует план
    ├── Safety Reviewer ──► проверяет безопасность
    └── approve / revise (до 3 раундов) / needs_human_professional
        ↓
Ответ { plan, review, rounds } → UI (данные также пишутся в data/output.md)
```

## Структура

```
app/
  page.tsx                    # UI: textarea + Run Agent + блок результата
  page.module.css            # стили страницы
  api/agent/run/route.ts     # POST-эндпоинт, вызывает harness
  layout.tsx                 # корневой layout (App Router)
src/
  agents/healthCoach.ts      # агент-коуч: промпт + askCoach()
  agents/safetyReviewer.ts   # агент-ревьюер: промпт, JSON-схема, askReviewer()
  harness/runHealthAgent.ts  # runHealthAgent(task): весь loop, провайдеры, предфильтр
data/
  profile.md                 # профиль пользователя
  log.md                     # дневник (сон, еда, тренировки)
  output.md                  # последний сгенерированный план
```

## 🔄 Переключение провайдеров

Через `.env` (`AI_PROVIDER`): `openrouter` (по умолчанию), `groq`, `together`, `anthropic`, `ollama`. Ключи и модель задаются в `.env`.

## Безопасность

- Агент не ставит диагнозы и не назначает лекарства.
- При медицинском запросе запрос блокируется предфильтром до вызова LLM и возвращается `needs_human_professional`.
- Это НЕ медицинский продукт.