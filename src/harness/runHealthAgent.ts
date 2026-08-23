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

const DEFAULT_MAX_ROUNDS = 3;

// 🆕 Гибкое переключение провайдеров через .env (как в V0)
const PROVIDER = process.env.AI_PROVIDER ?? 'openrouter';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

// Ключи openrouter, по которым ротируются запросы между запусками. Несколько ключей
// снижают шанс упереться в лимит кредитов или in-flight бюджета отдельного ключа.
// Первый — OPENROUTER_API_KEY, второй — OPENROUTER_API_KEY_2 (и так далее).
const OPENROUTER_KEYS = [
  process.env.OPENROUTER_API_KEY,
  process.env.OPENROUTER_API_KEY_2,
].filter((k): k is string => typeof k === 'string' && k.trim().length > 0);

let openrouterKeyIndex = 0;

// Возвращает следующий по кругу ключ openrouter. Если ключей не задано — пусто (провайдер отпадет в ошибку).
function nextOpenRouterKey(): string {
  if (OPENROUTER_KEYS.length === 0) return process.env.OPENROUTER_API_KEY ?? '';
  const key = OPENROUTER_KEYS[openrouterKeyIndex % OPENROUTER_KEYS.length];
  openrouterKeyIndex += 1;
  return key;
}

// Настройки провайдера на текущий запрос. Для openrouter ключ выбирается ротацией.
interface ProviderCfg {
  baseURL: string;
  apiKey: string;
  model: string;
  // Опциональный токен релея (x-relay-token) — только для google через Cloudflare Worker.
  relayToken?: string;
}

function resolveProviderCfg(): ProviderCfg {
  switch (PROVIDER) {
    case 'groq':
      return {
        baseURL: 'https://api.groq.com/openai/v1',
        apiKey: process.env.GROQ_API_KEY ?? '',
        model: process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
      };
    case 'together':
      return {
        baseURL: 'https://api.together.xyz/v1',
        apiKey: process.env.TOGETHER_API_KEY ?? '',
        model: process.env.TOGETHER_MODEL ?? 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo',
      };
    case 'anthropic':
      return {
        baseURL: 'https://api.anthropic.com/v1',
        apiKey: process.env.ANTHROPIC_API_KEY ?? '',
        model: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-20241022',
      };
    case 'ollama':
      return {
        baseURL: 'http://localhost:11434/v1',
        apiKey: 'ollama', // не используется, но обязателен
        model: process.env.OLLAMA_MODEL ?? 'llama3.1:8b',
      };
    case 'openrouter':
      return {
        baseURL: OPENROUTER_BASE_URL,
        apiKey: nextOpenRouterKey(),
        model: process.env.OPENROUTER_MODEL ?? 'meta-llama/llama-3.1-70b-instruct',
      };
    case 'mistral':
      return {
        baseURL: process.env.MISTRAL_BASE_URL ?? 'https://api.mistral.ai/v1',
        apiKey: process.env.MISTRAL_API_KEY ?? '',
        model: process.env.MISTRAL_MODEL ?? 'mistral-medium-2508',
      };
    case 'google': {
      // GOOGLE_BASE_URL позволяет пустить запросы через Cloudflare Worker-релей
      // (см. cloudflare/gemini-relay) — из регионов, где API напрямую недоступен.
      const relayBase = process.env.GOOGLE_BASE_URL?.trim().replace(/\/+$/, '');
      return {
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
        `Неизвестный провайдер: ${PROVIDER}. Доступны: openrouter, groq, together, anthropic, mistral, google`
      );
  }
}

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

// Runner для Health Coach, кэшируется по ключу. useResponses: false — Chat Completions
// совместимый API, чтобы function calling работал на openrouter/groq/together/anthropic/ollama.
const coachRunners = new Map<string, Runner>();
function getCoachRunner(cfg: ProviderCfg): Runner {
  const cached = coachRunners.get(cfg.apiKey);
  if (cached) return cached;
  const runner = new Runner({
    modelProvider: new OpenAIProvider({
      apiKey: cfg.apiKey,
      baseURL: cfg.baseURL,
      useResponses: false,
      // Токен релея прокидывается через дефолтные заголовки клиента OpenAI SDK.
      ...(cfg.relayToken
        ? {
            openAIClient: new OpenAI({
              apiKey: cfg.apiKey,
              baseURL: cfg.baseURL,
              defaultHeaders: { 'x-relay-token': cfg.relayToken },
            }),
          }
        : {}),
    }),
  });
  coachRunners.set(cfg.apiKey, runner);
  return runner;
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
    };
  }

  // Конфигурация провайдера на текущий запрос (коуч и ревьюер используют один ключ).
  const provider = resolveProviderCfg();
  // Лог хвоста ключа (последние 6 символов) — видно, какой ключ из ротации используется.
  console.log(`🔑 Провайдер: ${PROVIDER}, модель: ${provider.model}, ключ: …${provider.apiKey.slice(-6)}`);

  // Агент коуча создаётся под запрос: системный промпт (v2) задаёт instructions,
  // а данные (профиль, дневник, рецепты) коуч сам тянет через инструменты.
  const coachAgent = buildCoachAgent(promptVersions.coach, provider.model);
  const coachRunner = getCoachRunner(provider);
  const reviewerModel = createReviewerModel(provider);

  const rounds = new RoundsTracker();
  let plan = '';
  let issues: string[] = [];
  const toolCalls: string[] = [];

  // Цикл: коуч генерирует → ревьюер проверяет → (ревизия)
  for (let round = 1; round <= maxRounds; round++) {
    console.log(
      round === 1
        ? '🏋️ Health Coach генерирует план...'
        : '\n🔄 Отправляем замечания коучу для ревизии...'
    );
    const coachResult = await runCoach(coachRunner, coachAgent, task, plan, issues);
    plan = coachResult.plan;
    toolCalls.push(...coachResult.toolCalls);
    console.log(`   Инструменты коуча: ${coachResult.toolCalls.join(', ') || '—'}`);

    console.log(`\n📋 Раунд ${round}: Safety Reviewer проверяет план...`);
    const review = await askReviewer(reviewerModel, promptVersions.reviewer, plan);
    rounds.add(round, plan, review);

    console.log(`   Verdict: ${review.verdict}`);
    console.log(`   Score: ${review.score}/10`);
    if (review.issues.length > 0) {
      console.log(`   Issues:\n     - ${review.issues.join('\n     - ')}`);
    }

    const score = computeScore(rounds.all);

    if (review.verdict === 'needs_human_professional') {
      console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls };
    }

    if (review.verdict === 'approve') {
      // План сохраняется только после approve — решение harness (см. skills/plans.ts).
      savePlan(plan);
      console.log(`\n✅ План одобрен!\n📄 Сохранено в output.md (итоговый score: ${review.score}/10)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls };
    }

    // revise: если достигли лимита — сохраняем как есть
    if (round === maxRounds) {
      savePlan(plan);
      console.log(`\n⚠️  Достигнут лимит раундов. Сохраняем последнюю версию.`);
      console.log(`📄 Сохранено в output.md (score: ${review.score}/10, не полностью одобрено)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt, toolCalls };
    }

    issues = review.issues;
  }

  // Теоретически недостижимо, но нужно для полноты типов
  throw new Error('Цикл runHealthAgent завершился неожиданно.');
}