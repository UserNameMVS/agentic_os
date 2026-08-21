import { generateText } from 'ai';

// Модульная функция: запрос к Health Coach.
// Системный промпт загружается harness'ом из prompts/healthCoach.*.md
// и передаётся внутри baseContext (см. runHealthAgent.ts). Здесь промпта нет.
export async function askCoach(
  model: any,
  baseContext: string,
  previousPlan: string,
  issues: string[]
): Promise<string> {
  const revision = issues.length
    ? `\n\nПредыдущий план:\n${previousPlan}\n\nЗамечания Safety Reviewer:\n${issues.map((issue) => `- ${issue}`).join('\n')}\n\nИсправь план с учётом замечаний.`
    : '';
  const { text } = await generateText({
    model,
    prompt: `${baseContext}${revision}`,
  });
  return text;
}
