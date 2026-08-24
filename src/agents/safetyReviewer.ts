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
      // Ревьюер возвращает компактный JSON, но у gemini-2.5-flash (и других моделей)
      // «думалка» тратит место в лимите вывода: запас 8192 гарантирует, что JSON не
      // обрежется на середине issues (иначе parseReview достроит хвост, но лучше
      // не доводить до этого).
      maxOutputTokens: 8192,
    });
    return text;
  });
}