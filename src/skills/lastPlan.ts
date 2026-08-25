// Инструмент чтения последнего сохранённого (approved) плана из data/output.md.
// Нужен, когда пользователь просит построить что-то на основе «последнего плана»
// (например, список покупок к нему) — вместо выдумывания коуч должен взять
// фактический последний одобренный план из хранилища.
import { readFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Возвращает содержимое data/output.md (последний сохранённый план) или null.
export function readLastApprovedPlan(root = process.cwd()): string | null {
  try {
    const content = readFileSync(join(root, 'data', 'output.md'), 'utf-8').trim();
    return content.length > 0 ? content : null;
  } catch {
    return null;
  }
}

// Инструмент Health Coach: читает последний approved-план из data/output.md.
// Фабрика с инъекцией root — вместо модульного синглтона на неявном process.cwd().
export function createReadLastApprovedPlanTool(root = process.cwd()) {
  return tool({
    name: 'readLastApprovedPlan',
    description: [
      'Читает последний сохранённый (approved) wellness-план из data/output.md и возвращает его markdown.',
      'Вызови, когда задача ссылается на «последний план», «последний одобренный план»,',
      '«план из output», или когда надо построить список покупок/изменения «к последнему плану».',
      'После вызова используй полученный текст как источник данных.',
      'Параметров нет.',
    ].join(' '),
    // Опциональный параметр-заглушка (см. комментарий в skills/profile.ts).
    parameters: z.object({ detail: z.string().optional() }),
    execute: () => readLastApprovedPlan(root) ?? 'План не найден: data/output.md пуст или отсутствует.',
  });
}