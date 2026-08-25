// Локальные инструменты Health Coach — всё, что НЕ про чтение markdown-данных
// (те уехали на MCP-сервер markdown-health, см. src/mcp/). Фабрика с инъекцией
// root вместо модульных синглтонов: тестируемо, без скрытого process.cwd().
import type { Tool } from '@openai/agents';

import { createGenerateShoppingListTool } from './shopping';
import { createSuggestWorkoutTemplateTool } from './workouts';
import { createReadLastApprovedPlanTool } from './lastPlan';

export function createLocalCoachTools(root = process.cwd()): Tool[] {
  return [
    createSuggestWorkoutTemplateTool(),
    createGenerateShoppingListTool(root),
    createReadLastApprovedPlanTool(root),
  ];
}
