// Инструмент любимых рецептов: чтение data/recipes.md для Health Coach.
// Одна ответственность — отдать список любимых рецептов пользователя.
import { readFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Возвращает полный текст файла любимых рецептов.
export function listFavoriteRecipes(root = process.cwd()): string {
  return readFileSync(join(root, 'data', 'recipes.md'), 'utf-8');
}

// Инструмент Health Coach. Без параметров: читает рецепты целиком.
export const listFavoriteRecipesTool = tool({
  name: 'listFavoriteRecipes',
  description: [
    'Возвращает список любимых рецептов пользователя (завтраки, обеды, ужины, перекусы).',
    'Вызови, когда план питания или список покупок строится на любимых блюдах,',
    'либо когда пользователь просит «по любимым рецептам», «что приготовить».',
    'Параметров нет.',
  ].join(' '),
  // Опциональный параметр-заглушка — см. комментарий в skills/profile.ts.
  parameters: z.object({ detail: z.string().optional() }),
  execute: () => listFavoriteRecipes(),
});