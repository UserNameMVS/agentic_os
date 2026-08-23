// Инструмент списка покупок: извлекает продукты из плана и пишет data/shopping.md.
// Одна ответственность — превратить план питания в перечень покупок.
import { writeFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Выделяет строки-продукты из markdown-плана (строки, начинающиеся с "-", "*", "+" или "•").
export function extractProducts(planMarkdown: string): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const line of planMarkdown.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*+•]\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim();
    // Пропускаем пустые и служебные строки вида "Завтрак:" — это секции, а не продукты.
    if (!text || /^[#*_\-–—]*$/.test(text)) continue;
    if (!seen.has(text)) {
      seen.add(text);
      items.push(text);
    }
  }
  return items;
}

// Составляет список покупок по плану, пишет его в data/shopping.md и возвращает markdown.
export function generateShoppingList(planMarkdown: string): string {
  const products = extractProducts(planMarkdown);
  const list = [
    '# Список покупок',
    '',
    ...(products.length
      ? products.map((p) => `- ${p}`)
      : ['(в плане не найдены строки-продукты для списка)']),
  ].join('\n');
  writeFileSync(join(process.cwd(), 'data', 'shopping.md'), list, 'utf-8');
  return list;
}

// Инструмент Health Coach: принимает текст плана и возвращает (и сохраняет) список покупок.
export const generateShoppingListTool = tool({
  name: 'generateShoppingList',
  description: [
    'Принимает текст плана питания (planMarkdown) и превращает его в список покупок:',
    'извлекает строки-продукты, пишет результат в data/shopping.md и возвращает markdown списка.',
    'Вызови, когда пользователь просит «список покупок», «что купить», «покупки к плану».',
  ].join(' '),
  parameters: z.object({
    planMarkdown: z.string().describe('Полный markdown плана питания, для которого нужен список покупок.'),
  }),
  strict: true,
  execute: (input) => generateShoppingList((input as { planMarkdown: string }).planMarkdown),
});