// Загрузка промптов агентов из prompts/<name>.<version>.md.
// Одна ответственность — дать активные версии промптов по файлам.
import { readFileSync } from 'fs';
import { join } from 'path';

// Активные версии промптов. Смена значения подключает файл *.vX.md без правок кода.
// coach: v2 — Health Coach работает через инструменты (function calling) и сам решает,
// какие данные ему нужны (профиль, дневник, рецепты и т.д.).
export const ACTIVE_PROMPTS = {
  coach: 'v2',
  reviewer: 'v1',
} as const;

export type PromptName = keyof typeof ACTIVE_PROMPTS;

export type PromptVersions = Record<PromptName, string>;

const DEFAULT_FILES: Record<PromptName, string> = {
  coach: 'healthCoach',
  reviewer: 'safetyReviewer',
};

const PROMPTS_DIR = join(process.cwd(), 'prompts');

// Читает файл промпта по имени агента и версии (v1, v2, ...).
export function loadPrompt(name: PromptName, version: string): string {
  const file = `${DEFAULT_FILES[name]}.${version}.md`;
  try {
    return readFileSync(join(PROMPTS_DIR, file), 'utf-8');
  } catch {
    throw new Error(`Промпт не найден: ${file}`);
  }
}

// Загружает активные версии всех промптов согласно ACTIVE_PROMPTS.
export function loadActivePrompts(): PromptVersions {
  return {
    coach: loadPrompt('coach', ACTIVE_PROMPTS.coach),
    reviewer: loadPrompt('reviewer', ACTIVE_PROMPTS.reviewer),
  };
}