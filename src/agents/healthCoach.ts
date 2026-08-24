// Health Coach на OpenAI Agents SDK (function calling).
//
// Агент сам решает, какие данные ему нужны, и получает их через инструменты.
// Системный промпт загружается harness'ом из prompts/healthCoach.*.md и передаётся
// через instructions агента; в сам контекст запроса файлы больше не подставляются.
import { Agent, Runner } from '@openai/agents';
import type { RunItem, RunToolCallItem } from '@openai/agents';

import { getProfileTool } from '../skills/profile';
import { getRecentLogTool } from '../skills/logs';
import { listFavoriteRecipesTool } from '../skills/recipes';
import { suggestWorkoutTemplateTool } from '../skills/workouts';
import { generateShoppingListTool } from '../skills/shopping';
import { readLastApprovedPlanTool } from '../skills/lastPlan';

export interface CoachRunResult {
  plan: string;
  // Имена вызванных инструментов в порядке вызова (для обратной связи в UI).
  toolCalls: string[];
}

// Простой фиксированный массив инструментов Health Coach — без реестров и плагинов.
// savePlan сюда НЕ входит: персистентность плана контролирует harness (см. skills/plans.ts).
export const COACH_TOOLS = [
  getProfileTool,
  getRecentLogTool,
  listFavoriteRecipesTool,
  suggestWorkoutTemplateTool,
  generateShoppingListTool,
  readLastApprovedPlanTool,
];

// Собирает агента: instructions — системный промпт, model — имя модели провайдера.
export function buildCoachAgent(instructions: string, model: string): Agent {
  return new Agent({
    name: 'wellness_coach',
    instructions,
    model,
    tools: COACH_TOOLS,
    modelSettings: {
      // Ограничивает объём ответа, но с запасом: детальный wellness-план
      // (6 приёмов пищи + тренировка + триггеры) на русском легко уходит за
      // 1500 токенов, и модель обрезает finalOutput на середине структуры.
      // 4096 — компромисс между полнотой плана и защитой от перерасхода.
      maxTokens: 4096,
    },
  });
}

// Запускает коуча на один раунд: task + (при ревизии) предыдущий план и замечания ревьюера.
// Вернёт план и список вызванных инструментов.
export async function runCoach(
  runner: Runner,
  agent: Agent,
  task: string,
  previousPlan: string,
  issues: string[]
): Promise<CoachRunResult> {
  const revision = issues.length
    ? `\n\nПредыдущий план:\n${previousPlan}\n\nЗамечания Safety Reviewer:\n${issues
        .map((issue) => `- ${issue}`)
        .join('\n')}\n\nИсправь план с учётом замечаний.`
    : '';

  const result = await runner.run(agent, `${task}${revision}`.trim(), { stream: false });

  return {
    plan: String(result.finalOutput ?? ''),
    toolCalls: collectToolCalls(result.newItems),
  };
}

// Извлекает имена вызванных инструментов из новых элементов рана.
function collectToolCalls(items: RunItem[]): string[] {
  const names: string[] = [];
  for (const item of items) {
    if (item.type !== 'tool_call_item') continue;
    const raw = (item as RunToolCallItem).rawItem;
    // Среди вариантов rawItem нас интересует function_call: именно его писал вызов функции.
    if (raw.type === 'function_call') names.push(raw.name);
  }
  return names;
}
