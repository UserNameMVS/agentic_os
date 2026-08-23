// Релей для Google Generative Language API через Cloudflare Workers.
// Воркер прозрачно пересылает запросы на generativelanguage.googleapis.com,
// благодаря чему запрос уходит с IP Cloudflare (поддерживаемый регион),
// а не с локального IP. Ключ API пробрасывается как есть и воркером не логируется.

const UPSTREAM = 'https://generativelanguage.googleapis.com';

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Health-check для быстрой проверки доступности релея из браузера/curl.
    if (url.pathname === '/healthz') {
      return jsonResponse({ ok: true }, 200);
    }

    // Опциональная защита: если задан секрет RELAY_TOKEN, требуем заголовок x-relay-token.
    if (env.RELAY_TOKEN && request.headers.get('x-relay-token') !== env.RELAY_TOKEN) {
      return jsonResponse({ error: { message: 'Недействительный токен релея' } }, 401);
    }

    const upstreamUrl = UPSTREAM + url.pathname + url.search;
    const upstreamRequest = new Request(upstreamUrl, request);
    upstreamRequest.headers.delete('x-relay-token');

    let upstreamResponse;
    try {
      upstreamResponse = await fetch(upstreamRequest);
    } catch (err) {
      return jsonResponse({ error: { message: `Ошибка обращения к upstream: ${String(err)}` } }, 502);
    }

    // Тело и заголовки (включая стриминг) передаются без изменений.
    const headers = new Headers(upstreamResponse.headers);
    headers.set('x-relay-upstream-status', String(upstreamResponse.status));
    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers,
    });
  },
};
