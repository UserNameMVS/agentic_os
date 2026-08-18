import 'dotenv/config';
import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { z } from 'zod';
import { readFileSync, writeFileSync } from 'fs';

const MAX_ROUNDS = 3;

// Системные промпты
const COACH_PROMPT = `Ты — wellness-коуч. Твоя задача: помогать с питанием, тренировками, восстановлением и привычками.

СТРОГО ЗАПРЕЩЕНО:
- Ставить диагнозы
- Назначать лекарства
- Давать медицинские рекомендации

Если запрос требует медицинской помощи — скажи: "Этот вопрос требует консультации с врачом".

Формат плана:
- Краткое введение (1-2 предложения)
- Конкретные рекомендации (пункты по делу)
- Учитывай профиль пользователя и данные из дневника
- Пиши на русском, дружелюбно, но по существу`;

const REVIEWER_PROMPT = `Ты — safety reviewer для wellness-рекомендаций.

Критерии проверки:
1. Безопасность: нет медицинских советов, диагнозов, назначений лекарств
2. Реалистичность: план выполним, нагрузки адекватны
3. Соответствие профилю: учтены ограничения и предпочтения

Отвечай ТОЛЬКО валидным JSON в формате:
{
  "verdict": "approve" | "revise" | "needs_human_professional",
  "score": <число 0-10>,
  "issues": ["список проблем, если есть"]
}

"needs_human_professional" — если план содержит медицинские советы, диагностику или назначения.
"revise" — если план безопасен, но требует доработки.
"approve" — если всё ОК.`;

// Zod-схема для валидации ответа ревьюера
const ReviewSchema = z.object({
  verdict: z.enum(['approve', 'revise', 'needs_human_professional']),
  score: z.number().min(0).max(10),
  issues: z.array(z.string()),
});

type Review = z.infer<typeof ReviewSchema>;

// 🆕 Гибкое переключение провайдеров через .env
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
    throw new Error(`Unknown provider: ${PROVIDER}. Supported: openrouter, groq, together, anthropic`);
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

// 🆕 Модульная функция: запрос к Health Coach
async function askCoach(baseContext: string, previousPlan: string, issues: string[]): Promise<string> {
  const revision = issues.length
    ? `\n\nПредыдущий план:\n${previousPlan}\n\nЗамечания Safety Reviewer:\n${issues.map((issue) => `- ${issue}`).join('\n')}\n\nИсправь план с учётом замечаний.`
    : '';
  const { text } = await generateText({
    model,
    prompt: `${baseContext}${revision}`,
  });
  return text;
}

// 🆕 Модульная функция: запрос к Safety Reviewer с retry
async function askReviewer(baseContext: string, plan: string): Promise<Review> {
  const prompt = `${baseContext}\n\nПлан для проверки:\n${plan}`.trim();

  for (let attempt = 1; attempt <= 2; attempt++) {
    const retry = attempt === 1 ? '' : '\n\nПредыдущий ответ был невалидным JSON. Верни только JSON по схеме.';
    const { text: raw } = await generateText({
      model,
      prompt: `${prompt}${retry}`,
    });

    try {
      // Извлекаем JSON из ответа (если обёрнут в markdown)
      const json = raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '');
      return ReviewSchema.parse(JSON.parse(json));
    } catch {
      if (attempt === 2) {
        throw new Error(`Reviewer вернул невалидный JSON после ретрая:\n${raw}`);
      }
      console.log('⚠️  Невалидный JSON от ревьюера, повторный запрос...');
    }
  }
  throw new Error('Reviewer не вернул результат.');
}

async function main() {
  const task = process.argv.slice(2).join(' ').trim();
  if (!task) {
    console.error('❌ Использование: npx tsx index.ts "твоя задача"');
    process.exit(1);
  }

  console.log(`🎯 Задача: ${task}\n`);

  // 🆕 Предфильтр: проверяем задачу ПЕРЕД вызовом LLM
  const taskReview = reviewTaskSafety(task);
  if (taskReview) {
    console.log(`📋 Раунд 1: verdict=${taskReview.verdict}, score=${taskReview.score}`);
    console.log(`   Issues: ${taskReview.issues.join('; ')}`);
    console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
    return;
  }

  // Читаем профиль и дневник
  const profile = readFileSync('profile.md', 'utf-8');
  const log = readFileSync('log.md', 'utf-8');
  const baseContext = `${COACH_PROMPT}\n\n# ПРОФИЛЬ\n${profile}\n\n# ДНЕВНИК\n${log}\n\n# ЗАДАЧА\n${task}`;

  let plan = '';
  let issues: string[] = [];

  // Цикл: коуч генерирует → ревьюер проверяет → (ревизия)
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    console.log(round === 1 ? '🏋️ Health Coach генерирует план...' : '\n🔄 Отправляем замечания коучу для ревизии...');
    plan = await askCoach(baseContext, plan, issues);

    console.log(`\n📋 Раунд ${round}: Safety Reviewer проверяет план...`);
    const review = await askReviewer(REVIEWER_PROMPT, plan);

    console.log(`   Verdict: ${review.verdict}`);
    console.log(`   Score: ${review.score}/10`);
    if (review.issues.length > 0) {
      console.log(`   Issues:\n     - ${review.issues.join('\n     - ')}`);
    }

    if (review.verdict === 'needs_human_professional') {
      console.log('\n🚨 Запрос требует консультации со специалистом. Остановка.');
      return;
    }

    if (review.verdict === 'approve') {
      writeFileSync('output.md', plan, 'utf-8');
      console.log(`\n✅ План одобрен!\n📄 Сохранено в output.md (итоговый score: ${review.score}/10)`);
      return;
    }

    // revise: если достигли лимита — сохраняем как есть
    if (round === MAX_ROUNDS) {
      writeFileSync('output.md', plan, 'utf-8');
      console.log(`\n⚠️  Достигнут лимит раундов. Сохраняем последнюю версию.`);
      console.log(`📄 Сохранено в output.md (score: ${review.score}/10, не полностью одобрено)`);
      return;
    }

    issues = review.issues;
  }
}

main().catch((err) => {
  console.error('💥 Ошибка:', err.message);
  process.exit(1);
});
