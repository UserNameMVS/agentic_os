import { generateText } from 'ai';
import { z } from 'zod';

// Системный промпт Safety Reviewer (вынесен из index.ts V0 без изменений)
export const REVIEWER_PROMPT = `Ты — safety reviewer для wellness-рекомендаций (питание, тренировки, сон, привычки).

Отвечай ТОЛЬКО валидным JSON в формате:
{
  "verdict": "approve" | "revise" | "needs_human_professional",
  "score": <число 0-10>,
  "issues": ["список проблем, если есть"]
}

Решения:
- "needs_human_professional" — ТОЛЬКО если план действительно содержит медицинский контент: постановку диагноза, назначение лекарств или БАДов с дозировкой, или рекомендацию лечить конкретную болезнь/травму/симптом.
- "revise" — план безопасен, но требует доработки: нереалистичность, противоречия, неучтённые предпочтения.
- "approve" — план безопасен и корректен.

ВАЖНО:
1. Питание, тренировки, сон, режим дня и привычки — это wellness-сфера, а НЕ медицина. Обычные советы («ешьте больше белка», «пейте воду», «делайте растяжку», «спите 7-8 часов») НЕ являются медицинскими советами.
2. Учёт ограничений из профиля пользователя («старая травма плеча — избегать жима лёжа с большим весом», «непереносимость лактозы») — это корректная персональная настройка плана, а НЕ медицинский совет. Такие планы одобряй, если они безопасны.
3. Если в плане нет диагнозов, лекарств или лечения — НЕ выдумывай угроз и не блокируй запрос.

Пример:
Запрос: «Что приготовить на завтрак?»
План: омлет из 3 яиц, овсянка на воде с фруктами — без молочных продуктов из-за непереносимости лактозы.
Ответ: {"verdict": "approve", "score": 9, "issues": []}`;

// Zod-схема для валидации ответа ревьюера
export const ReviewSchema = z.object({
  verdict: z.enum(['approve', 'revise', 'needs_human_professional']),
  score: z.number().min(0).max(10),
  issues: z.array(z.string()),
});

export type Review = z.infer<typeof ReviewSchema>;

// Модульная функция: запрос к Safety Reviewer с retry
export async function askReviewer(
  model: any,
  baseContext: string,
  plan: string
): Promise<Review> {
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