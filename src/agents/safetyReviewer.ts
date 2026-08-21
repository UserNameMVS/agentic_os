import { generateText } from 'ai';
import { safeReviewWithRetry } from '../harness/validateReview';
import type { Review } from '../harness/validateReview';

// Модульная функция: запрос к Safety Reviewer.
// Системный промпт приходит из prompts/safetyReviewer.*.md (см. runHealthAgent.ts).
// Парсинг/валидация JSON и один ретрай вынесены в harness/validateReview.ts.
export async function askReviewer(
  model: any,
  reviewerPrompt: string,
  plan: string
): Promise<Review> {
  const basePrompt = `${reviewerPrompt}\n\nПлан для проверки:\n${plan}`.trim();
  return safeReviewWithRetry(async (hint) => {
    const { text } = await generateText({
      model,
      prompt: `${basePrompt}${hint}`,
    });
    return text;
  });
}