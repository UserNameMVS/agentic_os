// Логика профиля: чтение data/profile.md.
// Одна ответственность — отдать содержимое профиля пользователя.
// Раньше здесь был и tool() для Health Coach; после перехода на MCP файл
// открывает данные серверу (tools read_profile, resource profile://me),
// а не напрямую агенту.
import { readFileSync } from 'fs';
import { join } from 'path';

// Возвращает полный текст профиля (цель, ограничения, предпочтения, режим).
export function getProfile(root = process.cwd()): string {
  return readFileSync(join(root, 'data', 'profile.md'), 'utf-8');
}
