// Валидация ответа Safety Reviewer: Zod-схема, safe-parse и один ретрай.
// Одна ответственность — гарантировать, что от ревьюера пришёл валидный Review.
import { z } from 'zod';

// Zod-схема ответа Safety Reviewer (перенесена из agents/safetyReviewer.ts).
export const ReviewSchema = z.object({
  verdict: z.enum(['approve', 'revise', 'needs_human_professional']),
  score: z.number().min(0).max(10),
  issues: z.array(z.string()),
});

export type Review = z.infer<typeof ReviewSchema>;

// Извлекает JSON из ответа LLM (в т.ч. из markdown-обёртки) и валидирует по схеме.
export function parseReview(raw: string): Review {
  const json = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');
  return ReviewSchema.parse(JSON.parse(json));
}

const RETRY_HINT = '\n\nПредыдущий ответ был невалидным JSON. Верни только JSON по схеме.';

// Безопасный вызов ревьюера: одна попытка получения валидного Review,
// при неудаче — один ретрай с подсказкой вернуть только JSON.
// fetchRaw(hint) выполняет реальный запрос к LLM и возвращает сырой текст.
export async function safeReviewWithRetry(
  fetchRaw: (hint: string) => Promise<string>
): Promise<Review> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const hint = attempt === 1 ? '' : RETRY_HINT;
    const raw = await fetchRaw(hint);

    try {
      return parseReview(raw);
    } catch {
      if (attempt === 2) {
        throw new Error(`Ревьюер вернул невалидный JSON после ретрая:\n${raw}`);
      }
      console.log('⚠️  Невалидный JSON от ревьюера, повторный запрос...');
    }
  }

  throw new Error('Ревьюер не вернул результат.');
}