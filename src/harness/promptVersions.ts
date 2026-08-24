// Загрузка промптов агентов из prompts/<name>.<version>.md.
// Одна ответственность — дать активные версии промптов по файлам.
import { readFile } from 'fs/promises';
import { join } from 'path';

// Активные версии промптов. Смена значения подключает файл *.vX.md без правок кода.
// coach: v2 — Health Coach работает через инструменты (function calling) и сам решает,
// какие данные ему нужны (профиль, дневник, рецепты и т.д.).
// reviewer: v2 — Safety Reviewer возвращает рубрику из 5 осей; score и вердикт
// по порогу назначает harness (см. validateReview.normalizeReview).
export const ACTIVE_PROMPTS = {
  coach: 'v2',
  reviewer: 'v2',
} as const;

export type PromptName = keyof typeof ACTIVE_PROMPTS;

export type PromptVersions = Record<PromptName, string>;

const DEFAULT_FILES: Record<PromptName, string> = {
  coach: 'healthCoach',
  reviewer: 'safetyReviewer',
};

// Читает файл промпта по имени агента и версии (v1, v2, ...). root — корень проекта
// (позволяет тестировать модуль из другого каталога).
export async function loadPrompt(
  name: PromptName,
  version: string,
  root = process.cwd()
): Promise<string> {
  const file = `${DEFAULT_FILES[name]}.${version}.md`;
  try {
    return (await readFile(join(root, 'prompts', file), 'utf-8')).trim();
  } catch {
    throw new Error(`Промпт не найден: ${file}`);
  }
}

// Загружает активные версии всех промптов согласно ACTIVE_PROMPTS (параллельно).
export async function loadActivePrompts(root = process.cwd()): Promise<PromptVersions> {
  const [coach, reviewer] = await Promise.all([
    loadPrompt('coach', ACTIVE_PROMPTS.coach, root),
    loadPrompt('reviewer', ACTIVE_PROMPTS.reviewer, root),
  ]);
  return { coach, reviewer };
}