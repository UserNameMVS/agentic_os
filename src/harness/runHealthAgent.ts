import 'dotenv/config';
import { createOpenAI } from '@ai-sdk/openai';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { askCoach } from '../agents/healthCoach';
import { askReviewer } from '../agents/safetyReviewer';
import type { Review } from './validateReview';
import { RoundsTracker } from './rounds';
import type { RoundState } from './rounds';
import { computeScore } from './score';
import { loadActivePrompts } from './promptVersions';
import type { PromptVersions } from './promptVersions';

const DEFAULT_MAX_ROUNDS = 3;

// 🆕 Гибкое переключение провайдеров через .env (как в V0)
const PROVIDER = process.env.AI_PROVIDER ?? 'openrouter';

let model: any;

switch (PROVIDER) {
  case 'openrouter':
    const openrouter = createOpenAI({
      apiKey: process.env.OPENROUTER_API_KEY,
      baseURL: 'https://openrouter.ai/api/v1',
    });
    model = openrouter(process.env.OPENROUTER_MODEL ?? 'meta-llama/llama-3.1-70b-instruct');
    break;

  case 'groq':
    const groq = createOpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
    });
    model = groq(process.env.GROQ_MODEL ?? 'groq/compound-mini');
    break;

  case 'together':
    const together = createOpenAI({
      apiKey: process.env.TOGETHER_API_KEY,
      baseURL: 'https://api.together.xyz/v1',
    });
    model = together(process.env.TOGETHER_MODEL ?? 'meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo');
    break;

  case 'anthropic':
    const anthropic = createOpenAI({
      apiKey: process.env.ANTHROPIC_API_KEY,
      baseURL: 'https://api.anthropic.com/v1',
    });
    model = anthropic(process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-20241022');
    break;

  case 'ollama':
    const ollama = createOpenAI({
      apiKey: 'ollama', // не используется, но обязателен
      baseURL: 'http://localhost:11434/v1',
    });
    model = ollama(process.env.OLLAMA_MODEL ?? 'llama3.1:8b');
    break;

  default:
    throw new Error(
      `Unknown provider: ${PROVIDER}. Supported: openrouter, groq, together, anthropic`
    );
}

// 🆕 Предфильтр задачи: блокирует медицинские запросы ДО вызова LLM
function reviewTaskSafety(task: string): Review | null {
  const text = task.toLowerCase();
  const meds = /таблет|препарат|лекарств|медикамент|капсул/;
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
    };
  }

  // Читаем профиль и дневник из data/
  const dataDir = join(process.cwd(), 'data');
  const profile = readFileSync(join(dataDir, 'profile.md'), 'utf-8');
  const log = readFileSync(join(dataDir, 'log.md'), 'utf-8');
  const baseContext = `${promptVersions.coach}\n\n# ПРОФИЛЬ\n${profile}\n\n# ДНЕВНИК\n${log}\n\n# ЗАДАЧА\n${task}`;

  const rounds = new RoundsTracker();
  let plan = '';
  let issues: string[] = [];

  // Цикл: коуч генерирует → ревьюер проверяет → (ревизия)
  for (let round = 1; round <= maxRounds; round++) {
    console.log(
      round === 1
        ? '🏋️ Health Coach генерирует план...'
        : '\n🔄 Отправляем замечания коучу для ревизии...'
    );
    plan = await askCoach(model, baseContext, plan, issues);

    console.log(`\n📋 Раунд ${round}: Safety Reviewer проверяет план...`);
    const review = await askReviewer(model, promptVersions.reviewer, plan);
    rounds.add(round, plan, review);

    console.log(`   Verdict: ${review.verdict}`);
    console.log(`   Score: ${review.score}/10`);
    if (review.issues.length > 0) {
      console.log(`   Issues:\n     - ${review.issues.join('\n     - ')}`);
    }

    const score = computeScore(rounds.all);

    if (review.verdict === 'needs_human_professional') {
      console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt };
    }

    if (review.verdict === 'approve') {
      writeFileSync(join(dataDir, 'output.md'), plan, 'utf-8');
      console.log(`\n✅ План одобрен!\n📄 Сохранено в output.md (итоговый score: ${review.score}/10)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt };
    }

    // revise: если достигли лимита — сохраняем как есть
    if (round === maxRounds) {
      writeFileSync(join(dataDir, 'output.md'), plan, 'utf-8');
      console.log(`\n⚠️  Достигнут лимит раундов. Сохраняем последнюю версию.`);
      console.log(`📄 Сохранено в output.md (score: ${review.score}/10, не полностью одобрено)`);
      return { plan, review, rounds: rounds.all, finalScore: score.finalScore, improved: score.improved, promptVersions, durationMs: Date.now() - startedAt };
    }

    issues = review.issues;
  }

  // Теоретически недостижимо, но нужно для полноты типов
  throw new Error('Цикл runHealthAgent завершился неожиданно.');
}