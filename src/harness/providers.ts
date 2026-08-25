// Реестр LLM-провайдеров и цепочка фолбэка.
// Одна ответственность: знать, КАК строится конфиг каждого провайдера и
// В КАКОМ порядке их пробовать при исчерпании квоты/ошибках.
// Модуль самодостаточен: не зависит от промптов, цикла агентов и UI,
// поэтому переносится в другой проект копированием файла.

export type ProviderId =
  | 'openrouter'
  | 'openrouter-free'
  | 'groq'
  | 'together'
  | 'anthropic'
  | 'ollama'
  | 'mistral'
  | 'google';

export interface ProviderCfg {
  id: ProviderId;
  baseURL: string;
  apiKey: string;
  model: string;
  // Опциональный токен релея (x-relay-token) — только для google через Cloudflare Worker.
  relayToken?: string;
  // false = провайдер НЕ умеет tool calling коуча (@openai/agents сериализует
  // tool-call ответы в формате, который провайдер отклоняет). Такой провайдер
  // исключается из цепочки КОУЧА, но остаётся доступным текстовому ревьюеру.
  // Сейчас помечен только mistral — подробности в docs/MANUAL_UI_TESTS.md §6.
  supportsTools?: boolean;
}

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

// Ключи openrouter, по которым ротируются запросы между запусками. Несколько ключей
// снижают шанс упереться в лимит кредитов или in-flight бюджета отдельного ключа.
const OPENROUTER_KEYS = [
  process.env.OPENROUTER_API_KEY,
  process.env.OPENROUTER_API_KEY_2,
].filter((k): k is string => typeof k === 'string' && k.trim().length > 0);

let openrouterKeyIndex = 0;

function nextOpenRouterKey(): string {
  if (OPENROUTER_KEYS.length === 0) return process.env.OPENROUTER_API_KEY ?? '';
  const key = OPENROUTER_KEYS[openrouterKeyIndex % OPENROUTER_KEYS.length];
  openrouterKeyIndex += 1;
  return key;
}

// Строит конфиг провайдера по id. Кидает ошибку на неизвестном id.
export function buildProviderCfg(id: string): ProviderCfg {
  switch (id) {
    case 'groq':
      return {
        id: 'groq',
        baseURL: 'https://api.groq.com/openai/v1',
        apiKey: process.env.GROQ_API_KEY ?? '',
        model: process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
      };
    case 'together':
      return {
        id: 'together',
        baseURL: 'https://api.together.xyz/v1',
        apiKey: process.env.TOGETHER_API_KEY ?? '',
        model: process.env.TOGETHER_MODEL ?? 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo',
      };
    case 'anthropic':
      return {
        id: 'anthropic',
        baseURL: 'https://api.anthropic.com/v1',
        apiKey: process.env.ANTHROPIC_API_KEY ?? '',
        model: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-20241022',
      };
    case 'ollama':
      return {
        id: 'ollama',
        baseURL: 'http://localhost:11434/v1',
        // Заглушка: Ollama не проверяет ключ, но непустое значение обязательно —
      // иначе resolveProviderChain() исключит провайдера из цепочки фолбэка.
      apiKey: 'ollama',
        model: process.env.OLLAMA_MODEL ?? 'llama3.1:8b',
      };
    case 'openrouter':
      return {
        id: 'openrouter',
        baseURL: OPENROUTER_BASE_URL,
        apiKey: nextOpenRouterKey(),
        model: process.env.OPENROUTER_MODEL ?? 'meta-llama/llama-3.1-70b-instruct',
      };
    case 'openrouter-free':
      // Та же ротация ключей openrouter, но модель с суффиксом :free —
      // без оплаты. У бесплатных моделей жёсткие дневные лимиты на модель,
      // поэтому в цепочке они идут отдельной линией после платных.
      return {
        id: 'openrouter-free',
        baseURL: OPENROUTER_BASE_URL,
        apiKey: nextOpenRouterKey(),
        model: process.env.OPENROUTER_FREE_MODEL ?? 'nvidia/nemotron-3-super-120b-a12b:free',
      };
    case 'mistral':
      return {
        id: 'mistral',
        baseURL: process.env.MISTRAL_BASE_URL ?? 'https://api.mistral.ai/v1',
        apiKey: process.env.MISTRAL_API_KEY ?? '',
        model: process.env.MISTRAL_MODEL ?? 'mistral-medium-2508',
        // Runner сериализует tool-call ответы в OpenAI-формате, который Mistral
        // отклоняет с 422 «assistant.index». Ревьюеру (text-only) подходит.
        supportsTools: false,
      };
    case 'google': {
      // GOOGLE_BASE_URL позволяет пустить запросы через Cloudflare Worker-релей
      // (см. cloudflare/gemini-relay) — из регионов, где API напрямую недоступен.
      const relayBase = process.env.GOOGLE_BASE_URL?.trim().replace(/\/+$/, '');
      return {
        id: 'google',
        baseURL:
          relayBase && relayBase.length > 0
            ? `${relayBase}/v1beta/openai`
            : 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: process.env.GOOGLE_API_KEY ?? '',
        model: process.env.GOOGLE_MODEL ?? 'gemini-2.5-flash',
        relayToken: process.env.GOOGLE_RELAY_TOKEN?.trim() || undefined,
      };
    }
    default:
      throw new Error(
        `Неизвестный провайдер: ${id}. Доступны: openrouter, openrouter-free, groq, together, anthropic, mistral, ollama, google`
      );
  }
}

// Цепочка провайдеров для фолбэка.
// AI_FALLBACK_CHAIN="groq,google,mistral" — порядок перебора при ошибках.
// Если не задана — цепочка из одного AI_PROVIDER (прежнее поведение, нулевой регресс).
export function resolveProviderChain(): ProviderCfg[] {
  const raw = process.env.AI_FALLBACK_CHAIN?.trim();
  const ids = (
    raw && raw.length > 0 ? raw.split(',') : [process.env.AI_PROVIDER ?? 'openrouter']
  )
    .map(s => s.trim().toLowerCase())
    .filter(s => s.length > 0);

  const chain: ProviderCfg[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue; // дедуп: первый вхождение задаёт позицию
    seen.add(id);
    let cfg: ProviderCfg;
    try {
      cfg = buildProviderCfg(id);
    } catch (e) {
      console.warn(`⚠️  Цепочка: пропускаю неизвестного провайдера "${id}" (${String(e)})`);
      continue;
    }
    if (!cfg.apiKey || cfg.apiKey.trim().length === 0) {
      console.warn(`⚠️  Цепочка: у провайдера "${id}" нет ключа в .env — исключён из фолбэка`);
      continue;
    }
    chain.push(cfg);
  }

  if (chain.length === 0) {
    throw new Error('Цепочка провайдеров пуста: ни один провайдер не настроен (проверь .env)');
  }
  return chain;
}

// Публичная информация о провайдере для UI (без ключей и baseURL).
export interface ProviderInfo {
  id: ProviderId;
  model: string;
  // false = в .env нет ключа — провайдер недоступен.
  hasKey: boolean;
  // false = провайдер не умеет tool calling коуча (сейчас только mistral).
  supportsTools: boolean;
  // Провайдер на cooldown после 429.
  coolingDown: boolean;
  cooldownSec: number;
}

const ALL_PROVIDER_IDS: ProviderId[] = [
  'openrouter',
  'openrouter-free',
  'groq',
  'together',
  'anthropic',
  'ollama',
  'mistral',
  'google',
];

// Список всех провайдеров со статусом доступности — источник данных
// для GET /api/agent/providers. Секреты не раскрывает.
export function listProviders(): ProviderInfo[] {
  return ALL_PROVIDER_IDS.map(id => {
    const cfg = buildProviderCfg(id);
    const coolingDown = isCoolingDown(cfg.id);
    return {
      id,
      model: cfg.model,
      hasKey: cfg.apiKey.trim().length > 0,
      supportsTools: cfg.supportsTools !== false,
      coolingDown,
      cooldownSec: cooldownRemainingSec(cfg.id),
    };
  });
}

// --- Cooldown после исчерпания квоты ---

const COOLDOWN_MS = 10 * 60 * 1000; // 10 минут: покрывает поминутные лимиты и даёт остыть дневным
const cooldowns = new Map<ProviderId, number>();

export function isCoolingDown(id: ProviderId): boolean {
  const until = cooldowns.get(id);
  if (!until) return false;
  if (Date.now() >= until) {
    cooldowns.delete(id);
    return false;
  }
  return true;
}

export function cooldownRemainingSec(id: ProviderId): number {
  const until = cooldowns.get(id);
  return until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0;
}

// Помечаем провайдера «остывающим» только при rate-limit (429):
// сетевые сбои и мёртвые ключи не должны отправлять его в карантин.
export function markRateLimitCooldown(id: ProviderId): void {
  cooldowns.set(id, Date.now() + COOLDOWN_MS);
}

// Классификация ошибки: можно ли попробовать следующего провайдера.
// Фолбэк — на временные проблемы (квота, 5xx, сеть), мёртвую аутентификацию
// и исчерпанные кредиты (402). НЕ фолбэк — на 400 (наши ошибки: схема
// инструмента/запроса), их надо видеть и чинить.
//
// Нюанс: у ai-sdk есть собственные внутренние ретраи (generateText, maxRetries=2).
// Исчерпав их, он бросает НОВЫЙ Error с сообщением «Failed after N attempts.
// Last error: …» — statusCode исходной ошибки при этом теряется. Внутрь этой
// обёртки попадают только ретрайбельные ошибки (429/5xx/сеть), а нефолбэкаемые
// помечаются отдельной формулировкой «…with non-retryable error», поэтому
// такую обёртку можно смело отправлять по цепочке.
export function isFallbackable(err: unknown): boolean {
  const status = (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number') {
    if (status === 429 || status === 401 || status === 403 || status === 402) return true;
    if (status >= 500) return true;
    // Некоторые провайдеры отдают квоты как 400: у Groq превышение TPM приходит
    // статусом 400 с текстом «Request too large … on tokens per minute (TPM)».
    // Это квота, а не наша ошибка схемы — отправляем по цепочке.
    if (status === 400 && isRateLimitByMessage(err)) return true;
    return false;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    // Обёртка ai-sdk после исчерпания внутренних ретраев (ретрайбельная ветка).
    /failed after \d+ attempts\. last error:/.test(msg) ||
    // Квоты и лимиты, включая формулировку Groq про TPM без слова «rate limit».
    /\b429\b|rate.?limit|too many requests|quota/.test(msg) ||
    /tokens? per minute|\btpm\b/.test(msg) ||
    /\b40[123]\b|unauthorized|forbidden|invalid api key|payment required/.test(msg) ||
    /\b5\d{2}\b|bad gateway|service unavailable|internal server error/.test(msg) ||
    /fetch failed|econnrefused|etimedout|enotfound|socket hang up|terminated|network/.test(msg) ||
    // Общая формулировка OpenAI SDK при сетевом сбое (без statusCode).
    /connection error/.test(msg)
  );
}

// Rate-limit отдельно: только он отправляет провайдера в cooldown.
export function isRateLimit(err: unknown): boolean {
  const status = (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number') return status === 429;
  return isRateLimitByMessage(err);
}

// Текстовые признаки квоты/лимита (без учёта HTTP-статуса).
function isRateLimitByMessage(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return /\b429\b|rate.?limit|too many requests|quota/.test(msg) ||
    // Формулировка Groq про TPM без слов «rate limit»: «Request too large … TPM».
    /tokens? per minute|\btpm\b/.test(msg);
}

// Короткое описание ошибки для лога перехода (без стека и тела ответа).
export function shortErr(err: unknown): string {
  const status = (err as { statusCode?: number })?.statusCode;
  const msg = err instanceof Error ? err.message.split('\n')[0] : String(err);
  return typeof status === 'number' ? `HTTP ${status}` : msg.slice(0, 80);
}
