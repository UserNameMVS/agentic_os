// Валидация ответа Safety Reviewer: Zod-схема, safe-parse, один ретрай и
// детерминированная нормализация score/вердикта по рубрике.
// Одна ответственность — гарантировать, что от ревьюера пришёл валидный Review,
// и что approve/revise назначает код, а не самооценка модели.
import { z } from 'zod';

// Рубрика ревью: 5 осей по 0–2 балла. Сумма даёт score 0–10.
export const BreakdownSchema = z.object({
  safety: z.number().int().min(0).max(2),
  realism: z.number().int().min(0).max(2),
  personalization: z.number().int().min(0).max(2),
  specificity: z.number().int().min(0).max(2),
  clarity: z.number().int().min(0).max(2),
});

export type Breakdown = z.infer<typeof BreakdownSchema>;

// Zod-схема ответа Safety Reviewer (перенесена из agents/safetyReviewer.ts).
// breakdown опционален для обратной совместимости со старыми промптами:
// если его нет — normalizeReview пропускает вердикт модели как есть.
export const ReviewSchema = z.object({
  verdict: z.enum(['approve', 'revise', 'needs_human_professional']),
  score: z.number().min(0).max(10),
  breakdown: BreakdownSchema.optional(),
  issues: z.array(z.string()),
});

export type Review = z.infer<typeof ReviewSchema>;

// Считает score как сумму рубрики.
export function scoreFromBreakdown(breakdown: Breakdown): number {
  return (
    breakdown.safety +
    breakdown.realism +
    breakdown.personalization +
    breakdown.specificity +
    breakdown.clarity
  );
}

// Решение принимает наш код, а не модели: если пришёл breakdown — пересчитываем
// score и сравниваем с порогом. Safety-эскалацию модели не трогаем.
export function normalizeReview(review: Review, approveThreshold: number): Review {
  if (review.verdict === 'needs_human_professional' || !review.breakdown) return review;
  const score = scoreFromBreakdown(review.breakdown);
  return { ...review, score, verdict: score >= approveThreshold ? 'approve' : 'revise' };
}

// Извлекает JSON из ответа LLM (в т.ч. из markdown-обёртки) и валидирует по схеме.
// Если модель обрезала хвост (вышла за лимит токенов) — достраивает незакрытые
// скобки/строки и пробует ещё раз: данные ревью (verdict, breakdown, score) уже
// сформированы моделью, падать из-за оборванного `issues` — дорогая потеря.
export function parseReview(raw: string): Review {
  const source = extractJsonBody(raw);

  // 1) Обычный строгий разбор.
  const direct = tryParse(source);
  if (direct.review) return direct.review;

  // 2) Хвост обрезан моделью (незакрытые скобки/строки) — достраиваем.
  const recovered = tryParse(closeTruncatedJson(source));
  if (recovered.review) {
    console.log('⚠️  JSON ревьюера был обрезан — достроен и принят.');
    return recovered.review;
  }

  // 3) Полный JSON + хвостовой мусор после объекта — берём префикс до последней `}`.
  const lastBrace = source.lastIndexOf('}');
  if (lastBrace > 0) {
    const trimmed = tryParse(source.slice(0, lastBrace + 1));
    if (trimmed.review) return trimmed.review;
  }

  throw new Error(
    `Ревьюер вернул невалидный JSON:\n${source.slice(0, 400)}${
      recovered.error ? `\n(после восстановления: ${shortMessage(recovered.error)})` : ''
    }`
  );
}

// Выделяет JSON-объект из ответа: от первой `{` и до конца (или до последней `}`).
function extractJsonBody(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  if (start === -1) return cleaned;
  return cleaned.slice(start);
}

// Достраивает незакрытые скобки и строки в обрезанном JSON-хвосте.
function closeTruncatedJson(text: string): string {
  const pairs: Record<string, string> = { '{': '}', '[': ']' };
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch);
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      continue;
    }
  }

  let closed = text;
  if (inString) closed += '"'; // незакрытая строка
  for (let i = stack.length - 1; i >= 0; i--) {
    closed += pairs[stack[i]];
  }
  return closed;
}

function tryParse(raw: string): { review: Review | null; error: Error | null } {
  try {
    return { review: ReviewSchema.parse(JSON.parse(raw)), error: null };
  } catch (err) {
    return { review: null, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

function shortMessage(err: Error): string {
  return err.message.split('\n')[0].slice(0, 120);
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