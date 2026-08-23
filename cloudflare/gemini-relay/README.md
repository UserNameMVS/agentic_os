# Gemini Relay (Cloudflare Worker)

Прозрачный релей к `generativelanguage.googleapis.com` для регионов, где API недоступен.

## Деплой (один раз)

```bash
cd cloudflare/gemini-relay
npx wrangler login        # откроет браузер — войди в аккаунт Cloudflare
npx wrangler deploy       # выдаст URL вида https://gemini-relay.<твой-субдомен>.workers.dev
```

Опционально, защита релея от чужих запросов:

```bash
npx wrangler secret put RELAY_TOKEN   # введи любую длинную случайную строку
```

## Настройка проекта

В `.env`:

```env
AI_PROVIDER=google
GOOGLE_API_KEY=...            # уже есть
GOOGLE_BASE_URL=https://gemini-relay.<твой-субдомен>.workers.dev
# если задавал RELAY_TOKEN:
GOOGLE_RELAY_TOKEN=<та же строка>
```

## Проверка

```bash
curl https://gemini-relay.<твой-субдомен>.workers.dev/healthz   # → {"ok":true}
npm run dev                                                      # запуск агента
```
