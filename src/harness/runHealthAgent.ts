import 'dotenv/config';
import { createOpenAI } from '@ai-sdk/openai';
import { OpenAIProvider, Runner } from '@openai/agents';
import OpenAI from 'openai';
import { askReviewer } from '../agents/safetyReviewer';
import { buildCoachAgent, runCoach } from '../agents/healthCoach';
import { savePlan } from '../skills/plans';
import type { Review } from './validateReview';
import { RoundsTracker } from './rounds';
import type { RoundState } from './rounds';
import { computeScore } from './score';
import { loadActivePrompts } from './promptVersions';
import type { PromptVersions } from './promptVersions';
import {
  resolveProviderChain,
  isCoolingDown,
  cooldownRemainingSec,
  markRateLimitCooldown,
  isFallbackable,
  isRateLimit,
  shortErr,
  type ProviderCfg,
} from './providers';

const DEFAULT_MAX_ROUNDS = 3;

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

export type RunResult = {
  plan: string;
  review: Review;
  rounds: RoundState[];
  finalScore: number;
  improved: boolean;
  promptVersions: PromptVersions;
  durationMs: number;
  // Имена инструментов Health Coach, вызванных за все раунды (в порядке вызова).
  toolCalls: string[];
  // Какой провайдер фактически ответил (может отличаться от начала цепочки при фолбэке).
  providers: { coach: string; reviewer: string };
};

export async function runHealthAgent(task: string, maxRounds = DEFAULT_MAX_ROUNDS): Promise<RunResult> {
  const startedAt = Date.now();
  console.log(`🎯 Задача: ${task}\n`);

  const promptVersions = loadActivePrompts();

  // Предфильтр: проверяем задачу ПЕРЕД вызовом LLM
  const taskReview = reviewTaskSafety(task);
  if (taskReview) {
    console.log(`📋 Раунд 1: verdict=${taskReview.verdict}, score=${taskReview.score}`);
    console.log(`   Issues: ${taskReview.issues.join('; ')}`);
    console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
    return {
      plan: '',
      review: taskReview,
      rounds: [],
      finalScore: 0,
      improved: false,
      promptVersions,
      durationMs: Date.now() - startedAt,
      toolCalls: [],
      providers: { coach: '', reviewer: '' },
    };
  }

  // Цепочка провайдеров для фолбэка (см. harness/providers.ts).
  // AI_FALLBACK_CHAIN не задан → один провайдер из AI_PROVIDER (прежнее поведение).
  const chain = resolveProviderChain();
  console.log(`🔗 Цепочка фолбэка: ${chain.map(c => c.id).join(' → ')}`);

  // Коуч вызывает инструменты (function calling) — ему нужны только провайдеры
  // с supportsTools !== false (см. комментарий в harness/providers.ts).
  // Ревьюер text-only — идёт по полной цепочке.
  const coachChain = chain.filter(c => c.supportsTools !== false);
  if (coachChain.length === 0) {
    throw new Error(
      'Для коуча не осталось провайдеров с поддержкой tools: ' +
        chain.map(c => c.id).join(', ')
    );
  }
  if (coachChain.length < chain.length) {
    console.log(
      `🛠️  Без tools для коуча: ${chain.filter(c => c.supportsTools === false).map(c => c.id).join(', ')}`
    );
  }

  const rounds = new RoundsTracker();
  let plan = '';
  let issues: string[] = [];
  const toolCalls: string[] = [];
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
    const coach = await withFallback(coachChain, 'Health Coach', cfg =>
      runCoach(getCoachRunner(cfg), buildCoachAgent(promptVersions.coach, cfg.model), task, plan, issues)
    );
    plan = coach.result.plan;
    coachProvider = coach.cfg.id;
    toolCalls.push(...coach.result.toolCalls);
    console.log(`   Инструменты коуча: ${coach.result.toolCalls.join(', ') || '—'}`);

    console.log(`\n📋 Раунд ${round}: Safety Reviewer проверяет план...`);
    const reviewed = await withFallback(chain, 'Safety Reviewer', cfg =>
      askReviewer(createReviewerModel(cfg), promptVersions.reviewer, plan)
    );
    reviewerProvider = reviewed.cfg.id;
    const review = reviewed.result;
    rounds.add(round, plan, review);

    console.log(`   Verdict: ${review.verdict}`);
    console.log(`   Score: ${review.score}/10`);
    if (review.issues.length > 0) {
      console.log(`   Issues:\n     - ${review.issues.join('\n     - ')}`);
    }

    const score = computeScore(rounds.all);

    if (review.verdict === 'needs_human_professional') {
      console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls, providers: { coach: coachProvider, reviewer: reviewerProvider } };
    }

    if (review.verdict === 'approve') {
      // План сохраняется только после approve — решение harness (см. skills/plans.ts).
      savePlan(plan);
      console.log(`\n✅ План одобрен!\n📄 Сохранено в output.md (итоговый score: ${review.score}/10)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls, providers: { coach: coachProvider, reviewer: reviewerProvider } };
    }

    // revise: если достигли лимита — сохраняем как есть
    if (round === maxRounds) {
      savePlan(plan);
      console.log(`\n⚠️  Достигнут лимит раундов. Сохраняем последнюю версию.`);
      console.log(`📄 Сохранено в output.md (score: ${review.score}/10, не полностью одобрено)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls, providers: { coach: coachProvider, reviewer: reviewerProvider } };
    }

    issues = review.issues;
  }

  // Теоретически недостижимо, но нужно для полноты типов
  throw new Error('Цикл runHealthAgent завершился неожиданно.');
}