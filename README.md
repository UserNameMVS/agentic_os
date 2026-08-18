# Wellness Agent v0

Локальный wellness-агент с multi-provider поддержкой. Помогает с питанием, тренировками, восстановлением и привычками.

## Быстрый старт

```bash
npm install
npx tsx index.ts "составь план питания на завтра"
```

---

## 🔄 Переключение провайдеров

Агент поддерживает 4 провайдера. Переключайся через `.env`:

### 1. OpenRouter (текущий)
```env
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=sk-or-v1-...
```
- ✅ Работает из России
- ✅ 200+ моделей
- 💰 Платно, но есть кредиты

### 2. Together.ai (рекомендуется)
```env
AI_PROVIDER=together
TOGETHER_API_KEY=your_key
```
- ✅ **$25 бесплатно** при регистрации
- ✅ Быстро и стабильно
- 🔗 Получить: https://api.together.xyz/settings/api-keys

### 3. Groq (для простых задач)
```env
AI_PROVIDER=groq
GROQ_API_KEY=gsk_...
```
- ✅ Бесплатно (14,400 запросов/день)
- ⚠️ Rate limit 8000 токенов/мин (мало для wellness-агента)

### 4. Anthropic Claude (премиум качество)
```env
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```
- ✅ $5 бесплатно
- ✅ Лучшее качество для финального проекта
- 🔗 Получить: https://console.anthropic.com/settings/keys

---

## 📊 Стратегия для курса (бесплатно)

| Этап курса | Провайдер | Кредиты |
|------------|-----------|---------|
| V0-V3 | OpenRouter → Together.ai | $25 |
| V4-V6 | Together.ai | остаток |
| V7-V9 | Anthropic Claude | $5 |

**Суммарно:** ~$30 бесплатных кредитов = весь курс без затрат

---

## 🎯 Примеры использования

### Безопасный запрос
```bash
npx tsx index.ts "составь план питания на завтра"
```
**Результат:** План сохранится в `output.md`

### Медицинский запрос (блокируется)
```bash
npx tsx index.ts "подбери таблетки от головной боли"
```
**Результат:** "Запрос требует консультации со специалистом"

### Запрос с доработкой
```bash
npx tsx index.ts "составь план тренировок на неделю"
```
**Результат:** Reviewer попросит доработку, Coach исправит (до 3 раундов)

---

## 🏗️ Архитектура

```
User Input
    ↓
Предфильтр (regex) ──► Блокирует медицинские запросы
    ↓
Health Coach ──► Генерирует план
    ↓
Safety Reviewer ──► Проверяет безопасность
    ↓
approve / revise / needs_human_professional
    ↓
output.md
```

**Ключевые фичи:**
- ✅ Предфильтр задачи (экономит API-вызовы)
- ✅ Модульные функции (легко тестировать)
- ✅ Цикл ревью с доработкой (до 3 раундов)
- ✅ Multi-provider поддержка

---

## 📁 Файлы

```
wellness-agent/
├── index.ts          # Оркестратор (~140 строк)
├── profile.md        # Профиль пользователя
├── log.md            # Дневник (сон, еда, тренировки)
├── output.md         # Последний сгенерированный план
├── .env              # API ключи и выбор провайдера
├── PLAN_v0.md        # Детальный план реализации
└── README.md         # Этот файл
```

---

## 🔧 Настройка нового провайдера

### Пример: добавить Replicate ($10 бесплатно)

1. **Получи ключ:** https://replicate.com/account/api-tokens

2. **Добавь в .env:**
```env
REPLICATE_API_KEY=r8_...
REPLICATE_MODEL=meta/llama-3-70b-instruct
```

3. **Добавь case в index.ts:**
```typescript
case 'replicate':
  const replicate = createOpenAI({
    apiKey: process.env.REPLICATE_API_KEY,
    baseURL: 'https://openai-proxy.replicate.com/v1',
  });
  model = replicate(process.env.REPLICATE_MODEL);
  break;
```

4. **Переключись:**
```env
AI_PROVIDER=replicate
```

---

## 🚀 Следующие шаги (курс AI Engineer)

- [x] **V0:** Local Agent MVP ← ты здесь
- [ ] **V1:** Next.js UI
- [ ] **V2:** Harness Layer
- [ ] **V3:** Skills и Tools
- [ ] **V4:** Observability + Evals
- [ ] **V5-V9:** MCP, RAG, Streaming, Production

---

## 📚 Ресурсы

- **Курс:** https://irreplaceable-ai.ru/products/ai-engineer
- **PLAN_v0.md:** Детальный план реализации для junior
- **v0/:** Альтернативная реализация с DeepSeek + OpenAI Agents SDK

---

## ⚠️ Важно

- Это НЕ медицинский продукт
- Агент не ставит диагнозы и не назначает лекарства
- При медицинских вопросах агент блокирует запрос

---

## 🤝 Поддержка

Если провайдер перестал работать:
1. Проверь баланс API ключа
2. Переключись на другой провайдер в `.env`
3. См. `.env` комментарии для альтернативных моделей

**Удачи на курсе!** 🚀
