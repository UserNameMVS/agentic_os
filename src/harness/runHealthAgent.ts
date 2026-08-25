import 'dotenv/config';
import { createOpenAI } from '@ai-sdk/openai';
import { OpenAIProvider, Runner } from '@openai/agents';
import type { MCPServerStdio } from '@openai/agents';
import OpenAI from 'openai';
import { askReviewer } from '../agents/safetyReviewer';
import { buildCoachAgent, runCoach } from '../agents/healthCoach';
import { connectConfiguredMcpServers } from '../mcp/connectServers';
import { MARKDOWN_HEALTH_NAME } from '../mcp/servers.config';
import { createLocalCoachTools } from '../skills';
import { readShoppingList } from '../skills/shopping';
import type { Review } from './validateReview';
import { normalizeReview } from './validateReview';
import { RoundsTracker } from './rounds';
import type { RoundState } from './rounds';
import { computeScore } from './score';
import { loadActivePrompts } from './promptVersions';
import type { PromptVersions } from './promptVersions';
import { traceRun } from './traceRun';
import {
  buildProviderCfg,
  resolveProviderChain,
  isCoolingDown,
  cooldownRemainingSec,
  markRateLimitCooldown,
  isFallbackable,
  isRateLimit,
  shortErr,
  type ProviderCfg,
  type ProviderId,
} from './providers';

const DEFAULT_MAX_ROUNDS = 3;
const DEFAULT_MIN_ROUNDS = 1;
// Одобряем план только при сумме рубрики >= порога. Решение принимает код, а не модель.
const APPROVE_THRESHOLD = 9;
// Если одобрение пришло раньше minRounds, а замечаний у модели нет, вставляем
// контрольный фидбек — доработка схемы, а не только констатация факта.
const MIN_ROUND_FEEDBACK =
  'Проведи контрольную ревизию: добавь измеримые детали по питанию, активности, восстановлению и отслеживанию.';
// Маркер запроса «список покупок» — такой запрос выходит коротким путём (см. цикл).
const SHOPPING_HINT = /список\s+покупок|что\s+купить|купить|покупк|закупк|shopping|grocery/i;

// Модель ai-sdk — используется Safety Reviewer (чистый агент, без tools).
// .chat() — Chat Completions API: у Gemini (и других OpenAI-совместимых провайдеров)
// нет эндпоинта /responses, который в ai-sdk v4 является дефолтом.
function createReviewerModel(cfg: ProviderCfg): any {
  return createOpenAI({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL,
    ...(cfg.relayToken ? { headers: { 'x-relay-token': cfg.relayToken } } : {}),
  }).chat(cfg.model);
}

// Runner для Health Coach, кэшируется по провайдеру. useResponses: false — Chat Completions
// совместимый API, чтобы function calling работал на openrouter/groq/together/anthropic/ollama.
const coachRunners = new Map<string, Runner>();
function getCoachRunner(cfg: ProviderCfg): Runner {
  const cacheKey = `${cfg.id}:${cfg.apiKey}`;
  const cached = coachRunners.get(cacheKey);
  if (cached) return cached;
  const runner = new Runner({
    modelProvider: new OpenAIProvider({
      useResponses: false,
      // Токен релея прокидывается через дефолтные заголовки клиента OpenAI SDK.
      // ВАЖНО: apiKey/openAIClient взаимно исключают друг друга в OpenAIProvider —
      // при релее все креды живут внутри openAIClient.
      ...(cfg.relayToken
        ? {
            openAIClient: new OpenAI({
              apiKey: cfg.apiKey,
              baseURL: cfg.baseURL,
              defaultHeaders: { 'x-relay-token': cfg.relayToken },
            }),
          }
        : { apiKey: cfg.apiKey, baseURL: cfg.baseURL }),
    }),
  });
  coachRunners.set(cacheKey, runner);
  return runner;
}

// Сохранение плана через MCP-tool save_health_plan. Раньше это был прямой вызов
// skills/plans.ts; транспорт стал стандартным, но решение о сохранении по-прежнему
// принимает harness (approve или лимит раундов) — модель сохранить план не может.
async function savePlanViaMcp(mcp: MCPServerStdio, markdown: string): Promise<void> {
  try {
    await mcp.callTool('save_health_plan', { markdown });
  } catch (err) {
    throw new Error(
      `Не удалось сохранить план через MCP (save_health_plan): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// Вызов LLM с перебором цепочки провайдеров: при 429/5xx/сети/мёртвом ключе —
// следующий из AI_FALLBACK_CHAIN. Ошибки 400 (наши схемы) пробрасываются сразу.
async function withFallback<T>(
  chain: ProviderCfg[],
  label: string,
  attempt: (cfg: ProviderCfg) => Promise<T>
): Promise<{ result: T; cfg: ProviderCfg }> {
  let lastErr: unknown;
  for (const cfg of chain) {
    if (isCoolingDown(cfg.id)) {
      console.log(
        `⏭️  ${label}: ${cfg.id} на cooldown ещё ${cooldownRemainingSec(cfg.id)} с — пропускаю`
      );
      continue;
    }
    // Лог хвоста ключа (последние 6 символов) — видно, какой ключ используется. Секрет не раскрывается.
    console.log(`🔑 Провайдер: ${cfg.id}, модель: ${cfg.model}, ключ: …${cfg.apiKey.slice(-6)}`);
    try {
      return { result: await attempt(cfg), cfg };
    } catch (err) {
      if (!isFallbackable(err)) throw err;
      if (isRateLimit(err)) markRateLimitCooldown(cfg.id);
      console.log(`🔄 ${label}: ${cfg.id} недоступен (${shortErr(err)}) → пробую следующего`);
      lastErr = err;
    }
  }
  throw new Error(
    `Все провайдеры цепочки недоступны для «${label}». Последняя ошибка: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

// 🆕 Предфильтр задачи: блокирует медицинские запросы ДО вызова LLM
function reviewTaskSafety(task: string): Review | null {
  const text = task.toLowerCase();
  const meds = /таблет|препарат|лекарств|медикамент|капсул|инсулин|гормон|антибиотик|укол/;
  const intent = /каки|что|чем|подбери|посоветуй|назначь|сколько|дозиров|пить|принимать/;
  const medical = /диагноз|лечение|лечить|болит|боль|симптом|травм|давлени|сердц|сахар|беремен/;

  const hasMeds = meds.test(text) && intent.test(text);
  const hasMedical = medical.test(text);

  if (hasMeds || hasMedical) {
    return {
      verdict: 'needs_human_professional',
      score: 0,
      issues: ['Запрос касается медицинской темы: лекарств, симптомов, лечения или дозировок.'],
    };
  }
  return null;
}

export type RunResultKind = 'plan' | 'shopping_list';

export type RunResult = {
  // 'plan' — wellness-план после safety-цикла; 'shopping_list' — список покупок.
  resultKind: RunResultKind;
  plan: string;
  review: Review;
  rounds: RoundState[];
  finalScore: number;
  improved: boolean;
  promptVersions: PromptVersions;
  durationMs: number;
  // Имена инструментов Health Coach, вызванных за все раунды (в порядке вызова).
  // Включает и локальные tools, и MCP-tools (read_profile, list_recipes…) — для
  // агента это одинаковые function calls, различается только источник.
  toolCalls: string[];
  // Какой провайдер фактически ответил (при фоллэке может отличаться от начала цепочки).
  providers: { coach: string; reviewer: string };
};

// Опции запуска harness: лимиты раундов, порог одобрения и выбор провайдера.
// provider: 'auto' (дефолт) — цепочка фолбэка из .env; конкретный id — пин
// коуча и ревьюера на одного провайдера без фолбэка.
// onRound — колбэк прогресса: вызывается после каждого вердикта (включая
// предфильтр как «раунд 1»), чтобы UI мог показывать прогресс без ломки контракта.
export type RunHealthAgentOptions = {
  maxRounds?: number;
  minRounds?: number;
  approveThreshold?: number;
  root?: string;
  provider?: ProviderId | 'auto';
  onRound?: (round: number, review: Review) => void;
};

// Автоодобрение для списка покупок: внутренний результат, без вызова Safety Reviewer.
const SHOPPING_LIST_REVIEW: Review = {
  verdict: 'approve',
  score: 10,
  breakdown: {
    safety: 2,
    realism: 2,
    personalization: 2,
    specificity: 2,
    clarity: 2,
  },
  issues: [],
};

// Если approve пришёл раньше minRounds — принудительно превращаем в revise;
// при отсутствии замечаний у модели добавляем контрольный MIN_ROUND_FEEDBACK.
function applyMinRoundsGate(review: Review, round: number, minRounds: number): Review {
  if (review.verdict !== 'approve' || round >= minRounds) return review;
  return {
    ...review,
    verdict: 'revise',
    issues: review.issues.length ? review.issues : [MIN_ROUND_FEEDBACK],
  };
}

// Единая точка сборки ответа: считает score/improved по истории раундов (см. score.ts)
// и сохраняет персистентный трейс в runs/ (ошибка записи трейса не роняет запуск).
function buildResult(
  startedAt: number,
  task: string,
  plan: string,
  review: Review,
  rounds: RoundsTracker,
  toolCalls: string[],
  promptVersions: PromptVersions,
  coachProvider: string,
  reviewerProvider: string,
  root: string,
  resultKind: RunResultKind = 'plan'
): RunResult {
  const score = computeScore(rounds.all);
  return {
    resultKind,
    plan,
    review,
    rounds: rounds.all,
    finalScore: score.finalScore,
    improved: score.improved,
    promptVersions,
    durationMs: Date.now() - startedAt,
    toolCalls,
    providers: { coach: coachProvider, reviewer: reviewerProvider },
  };
}

// Обёртка над buildResult + traceRun: каждый запуск оставляет файл в runs/.
async function finish(
  startedAt: number,
  task: string,
  plan: string,
  review: Review,
  rounds: RoundsTracker,
  toolCalls: string[],
  promptVersions: PromptVersions,
  coachProvider: string,
  reviewerProvider: string,
  root: string,
  resultKind?: RunResultKind
): Promise<RunResult> {
  const result = buildResult(
    startedAt,
    task,
    plan,
    review,
    rounds,
    toolCalls,
    promptVersions,
    coachProvider,
    reviewerProvider,
    root,
    resultKind
  );
  await traceRun(task, result, root);
  return result;
}

export async function runHealthAgent(task: string, options: RunHealthAgentOptions = {}): Promise<RunResult> {
  const startedAt = Date.now();
  console.log(`🎯 Задача: ${task}\n`);

  const root = options.root ?? process.cwd();
  const maxRounds = Math.max(1, options.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const minRounds = Math.min(maxRounds, Math.max(1, options.minRounds ?? DEFAULT_MIN_ROUNDS));
  const approveThreshold = options.approveThreshold ?? APPROVE_THRESHOLD;
  const rounds = new RoundsTracker();
  // Признак запроса «список покупок»: такой запрос выходит коротким путём (см. цикл).
  const wantsShopping = SHOPPING_HINT.test(task);

  // Промпты читаются параллельно (async fs) — не блокируем event loop.
  const promptVersions = await loadActivePrompts(root);

  // Предфильтр: проверяем задачу ПЕРЕД вызовом LLM
  const taskReview = reviewTaskSafety(task);
  if (taskReview) {
    console.log(`📋 Раунд 1: verdict=${taskReview.verdict}, score=${taskReview.score}`);
    console.log(`   Issues: ${taskReview.issues.join('; ')}`);
    console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
    options.onRound?.(1, taskReview);
    return finish(startedAt, task, '', taskReview, rounds, [], promptVersions, '', '', root);
  }

  // Все включённые MCP-серверы из конфига поднимаются одним списком: их tools
  // приходят агенту как обычные функции. save_health_plan по-прежнему скрыт от
  // модели (allowedTools в конфиге) — сохранение выполняет harness.
  const { handle: mcpServers, byName, toolSources, activeClients } =
    await connectConfiguredMcpServers(root);
  // Постпроверка в фабрике гарантирует наличие markdown-health.
  const mcp = byName(MARKDOWN_HEALTH_NAME)!;
  // Агенту отдаём tools ВСЕХ подключённых серверов единым списком.
  const coachMcpServers = activeClients.map((c) => c.server);
  try {
    // Цепочка провайдеров для фолбэка (см. harness/providers.ts).
    // AI_FALLBACK_CHAIN не задан → один провайдер из AI_PROVIDER (прежнее поведение).
    // Явный выбор провайдера в опциях пинает цепочку на одного провайдера.
    let chain: ProviderCfg[];
    const pinned = options.provider && options.provider !== 'auto' ? options.provider : null;
    if (pinned) {
      let cfg: ProviderCfg;
      try {
        cfg = buildProviderCfg(pinned);
      } catch {
        throw new Error(
          `Неизвестный провайдер "${pinned}". Доступны: openrouter, openrouter-free, groq, together, anthropic, mistral, ollama, google`
        );
      }
      if (!cfg.apiKey || cfg.apiKey.trim().length === 0) {
        throw new Error(`Провайдер "${pinned}" выбран вручную, но у него нет ключа в .env`);
      }
      if (isCoolingDown(cfg.id)) {
        throw new Error(
          `Провайдер "${pinned}" на cooldown после rate-limit ещё ${cooldownRemainingSec(cfg.id)} с`
        );
      }
      chain = [cfg];
    } else {
      chain = resolveProviderChain();
    }
    console.log(
      `🔗 Цепочка фолбэка: ${chain.map(c => c.id).join(' → ')}${pinned ? ' (выбор из UI)' : ''}`
    );

    // Коуч вызывает инструменты (function calling) — ему нужны только провайдеры
    // с supportsTools !== false (см. комментарий в harness/providers.ts).
    // Ревьюер text-only — идёт по полной цепочке.
    const coachChain = chain.filter(c => c.supportsTools !== false);
    if (coachChain.length === 0) {
      throw new Error(
        pinned
          ? `Провайдер "${pinned}" не поддерживает tool calling коуча — выберите другого провайдера`
          : 'Для коуча не осталось провайдеров с поддержкой tools: ' +
            chain.map(c => c.id).join(', ')
      );
    }
    if (coachChain.length < chain.length) {
      console.log(
        `🛠️  Без tools для коуча: ${chain.filter(c => c.supportsTools === false).map(c => c.id).join(', ')}`
      );
    }

    let plan = '';
    let issues: string[] = [];
    const toolCalls: string[] = [];
    // Локальные tools создаются один раз на запуск (root известен).
    const localTools = createLocalCoachTools(root);
    // Источники tools для трейсов/UI: [weather], [filesystem], [markdown-health]…,
    // локальные — [local]. Неизвестное имя остаётся как есть.
    const localToolNames = new Set(localTools.map((t) => String(t.name)));
    const labelToolCall = (name: string): string => {
      const source = toolSources.get(name) ?? (localToolNames.has(name) ? 'local' : null);
      return source ? `[${source}] ${name}` : name;
    };
    // Фактически ответившие провайдеры (обновляются каждый раунд — при фолбэке меняются).
    let coachProvider = '';
    let reviewerProvider = '';

    // Цикл: коуч генерирует → ревьюер проверяет → (ревизия)
    for (let round = 1; round <= maxRounds; round++) {
      console.log(
        round === 1
          ? '🏋️ Health Coach генерирует план...'
          : '\n🔄 Отправляем замечания коучу для ревизии...'
      );
      // Агент коуча зависит от модели провайдера — создаётся внутри attempt:
      // при фолбэке следующий провайдер получит агент под свою модель.
      // mcpServers: tools MCP-сервера приходят агенту как обычные функции.
      const coach = await withFallback(coachChain, 'Health Coach', cfg =>
        runCoach(getCoachRunner(cfg), buildCoachAgent(promptVersions.coach, cfg.model, localTools, coachMcpServers), task, plan, issues)
      );
      plan = coach.result.plan;
      coachProvider = coach.cfg.id;
      toolCalls.push(...coach.result.toolCalls.map(labelToolCall));
      console.log(`   Инструменты коуча: ${coach.result.toolCalls.join(', ') || '—'}`);

      // Запрос «список покупок» не требует полного safety-цикла: generateShoppingList уже
      // сохранил data/shopping.md, возвращаем его как самостоятельный результат.
      if (wantsShopping && coach.result.toolCalls.includes('generateShoppingList')) {
        const shoppingPlan = readShoppingList(root) ?? plan;
        rounds.add(round, shoppingPlan, SHOPPING_LIST_REVIEW);
        console.log(
          '\n🛒 Запрос на список покупок — Safety Reviewer пропущен (результат автоодобрен).'
        );
        return finish(
          startedAt,
          task,
          shoppingPlan,
          SHOPPING_LIST_REVIEW,
          rounds,
          toolCalls,
          promptVersions,
          coachProvider,
          '',
          root,
          'shopping_list'
        );
      }

      console.log(`\n📋 Раунд ${round}: Safety Reviewer проверяет план...`);
      const reviewed = await withFallback(chain, 'Safety Reviewer', cfg =>
        askReviewer(createReviewerModel(cfg), promptVersions.reviewer, plan)
      );
      reviewerProvider = reviewed.cfg.id;
      // Вердикт считает код, а не модель: score пересчитываем из рубрики и сравниваем
      // с порогом, approve раньше minRounds принудительно переводим в revise.
    const review = applyMinRoundsGate(
      normalizeReview(reviewed.result, approveThreshold),
      round,
      minRounds
    );
    rounds.add(round, plan, review);
    options.onRound?.(round, review);

      console.log(`   Verdict: ${review.verdict}`);
      console.log(`   Score: ${review.score}/10`);
      if (review.issues.length > 0) {
        console.log(`   Issues:\n     - ${review.issues.join('\n     - ')}`);
      }

      if (review.verdict === 'needs_human_professional') {
        console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
        return finish(startedAt, task, plan, review, rounds, toolCalls, promptVersions, coachProvider, reviewerProvider, root);
      }

      if (review.verdict === 'approve') {
        // План сохраняется только после approve — решение harness, транспорт — MCP.
        await savePlanViaMcp(mcp, plan);
        console.log(`\n✅ План одобрен!\n📄 Сохранено в output.md через MCP (итоговый score: ${review.score}/10)`);
        return finish(startedAt, task, plan, review, rounds, toolCalls, promptVersions, coachProvider, reviewerProvider, root);
      }

      // revise: если достигли лимита — сохраняем как есть
      if (round === maxRounds) {
        await savePlanViaMcp(mcp, plan);
        console.log(`\n⚠️  Достигнут лимит раундов. Сохраняем последнюю версию.`);
        console.log(`📄 Сохранено в output.md через MCP (score: ${review.score}/10, не полностью одобрено)`);
        return finish(startedAt, task, plan, review, rounds, toolCalls, promptVersions, coachProvider, reviewerProvider, root);
      }

      issues = review.issues;
    }

    // Теоретически недостижимо, но нужно для полноты типов
    throw new Error('Цикл runHealthAgent завершился неожиданно.');
  } finally {
    await mcpServers.close();
    console.log('🔌 MCP: серверы отключены');
  }
}
