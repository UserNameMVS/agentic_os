// Инструмент дневника: чтение последних N дней из data/log.md для Health Coach.
// Одна ответственность — отдать свежие наблюдения (сон, еда, тренировки).
import { readFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

interface LogBlock {
  date: string;
  body: string;
}

// Разбирает log.md на блоки по заголовкам "## YYYY-MM-DD".
function parseLogBlocks(raw: string): LogBlock[] {
  const blocks: LogBlock[] = [];
  let current: { date: string; body: string[] } | null = null;
  const header = /^##\s+(\d{4}-\d{2}-\d{2})\s*$/;

  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(header);
    if (match) {
      if (current) blocks.push({ date: current.date, body: current.body.join('\n').trim() });
      current = { date: match[1], body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) blocks.push({ date: current.date, body: current.body.join('\n').trim() });
  return blocks;
}

// Возвращает последние `days` дней дневника (строкой), по умолчанию — последние 7 суток.
export function getRecentLog(days = 7, root = process.cwd()): string {
  const raw = readFileSync(join(root, 'data', 'log.md'), 'utf-8');
  const blocks = parseLogBlocks(raw).filter((b) => b.date);
  if (blocks.length === 0) return 'Дневник пуст.';

  const todayMs = new Date().getTime();
  const cutoffMs = todayMs - (days - 1) * 24 * 60 * 60 * 1000;
  const window = blocks
    .map((b) => ({ block: b, time: new Date(`${b.date}T00:00:00`).getTime() }))
    .filter((x) => x.time >= cutoffMs && x.time <= todayMs);

  if (window.length === 0) {
    return `За последние ${days} дн. записей в дневнике нет.`;
  }
  return window.map((x) => `## ${x.block.date}\n${x.block.body}`).join('\n\n');
}

// Инструмент Health Coach: параметр days — сколько последних дней дневника вернуть.
export const getRecentLogTool = tool({
  name: 'getRecentLog',
  description: [
    'Возвращает записи дневника (сон, тренировки, питание, самочувствие) за последние days дней.',
    'Вызови, когда план должен учитывать недавние данные: сколько спал, какие тренировки были,',
    'что ел, как себя чувствовал.',
  ].join(' '),
  parameters: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(30)
      .describe('Сколько последних дней дневника вернуть (по умолчанию 7).'),
  }),
  strict: true,
  execute: (input) => getRecentLog((input as { days?: number }).days ?? 7),
});