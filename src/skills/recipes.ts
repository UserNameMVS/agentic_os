// Логика любимых рецептов: чтение data/recipes.md.
// Одна ответственность — отдать список любимых рецептов пользователя.
// После перехода на MCP данные открывает MCP-сервер (list_recipes,
// resource recipes://all), а не tool агента напрямую.
import { readFileSync } from 'fs';
import { join } from 'path';

// Возвращает полный текст файла любимых рецептов.
export function listFavoriteRecipes(root = process.cwd()): string {
  return readFileSync(join(root, 'data', 'recipes.md'), 'utf-8');
}
