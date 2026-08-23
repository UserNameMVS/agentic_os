import { generateText } from 'ai';
import { safeReviewWithRetry } from '../harness/validateReview';
import type { Review } from '../harness/validateReview';

// Модульная функция: запрос к Safety Reviewer.
// ВАЖНО: ревьюер — «чистый» агент. Он получает ТОЛЬКО текст плана и возвращает
// JSON-вердикт. Никаких инструментов и никаких побочных эффектов: у ревьюера нет
// доступа к файлам, сохранить план он не может. Так гарантируется, что проверка
// безопасности не повлияет на состояние и не обойдёт решения harness.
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
      maxOutputTokens: 2048, // ревьюер возвращает компактный JSON; предел защищает от перерасхода
    });
    return text;
  });
}