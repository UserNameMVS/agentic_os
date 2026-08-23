// Инструмент профиля: чтение data/profile.md для Health Coach.
// Одна ответственность — отдать содержимое профиля пользователя.
import { readFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Возвращает полный текст профиля (цель, ограничения, предпочтения, режим).
export function getProfile(): string {
  return readFileSync(join(process.cwd(), 'data', 'profile.md'), 'utf-8');
}

// Инструмент Health Coach. Без параметров: читает профиль целиком.
// Описание — часть интерфейса модели: важно объяснить, КОГДА его вызывать.
export const getProfileTool = tool({
  name: 'getProfile',
  description: [
    'Возвращает профиль пользователя: цель (например, набор мышечной массы),',
    'ограничения (непереносимость лактозы, старая травма плеча и т.п.),',
    'предпочтения в еде и тренировках, текущий режим (частота тренировок, калорийность).',
    'Вызови ПЕРЕД составлением плана, чтобы учесть индивидуальные особенности.',
    'Параметров нет.',
  ].join(' '),
  parameters: z.object({}),
  strict: true,
  execute: () => getProfile(),
});