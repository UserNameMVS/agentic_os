// Персистентный трейс запуска: сохраняет JSON-файл в runs/ после каждого запуска.
// Одна ответственность — сериализовать результат запуска на диск. Ошибка записи
// НЕ роняет сам запуск (логируем и продолжаем).
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import type { RunResult } from './runHealthAgent';
import { ACTIVE_PROMPTS } from './promptVersions';

// Метки активных версий промптов ('v2', ...) вместо полного текста — трейс остаётся компактным.
const PROMPT_VERSION_LABELS = { ...ACTIVE_PROMPTS };

// Формат трейса: компактная запись запуска для последующего replay и сравнения.
export interface RunTrace {
  runId: string;
  task: string;
  promptVersions: { coach: string; reviewer: string };
  model: { coach: string; reviewer: string };
  rounds: Array<{
    round: number;
    planExcerpt: string; // первые 500 символов плана
    review: RunResult['rounds'][number]['review'];
  }>;
  toolCalls: string[];
  finalScore: number;
  verdict: RunResult['review']['verdict'];
  durationMs: number;
  createdAt: string;
}

const PLAN_EXCERPT_LENGTH = 500;

// Строит трейс из результата runHealthAgent. Чистая функция — без побочных эффектов.
export function buildTrace(task: string, result: RunResult): RunTrace {
  const createdAt = new Date();
  return {
    runId: `run-${createdAt.getTime()}`,
    task,
    promptVersions: { ...PROMPT_VERSION_LABELS },
    model: {
      coach: result.providers.coach || '—',
      reviewer: result.providers.reviewer || '—',
    },
    rounds: result.rounds.map((r) => ({
      round: r.round,
      planExcerpt: r.plan.slice(0, PLAN_EXCERPT_LENGTH),
      review: r.review,
    })),
    toolCalls: result.toolCalls,
    finalScore: result.finalScore,
    verdict: result.review.verdict,
    durationMs: result.durationMs,
    createdAt: createdAt.toISOString(),
  };
}

// Сохраняет трейс в runs/run-<timestamp>.json и возвращает путь к файлу.
// При ошибке записи возвращает null (запуск не должен падать из-за трейса).
export async function traceRun(
  task: string,
  result: RunResult,
  root: string = process.cwd()
): Promise<string | null> {
  try {
    const trace = buildTrace(task, result);
    const dir = join(root, 'runs');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${trace.runId}.json`);
    await writeFile(file, JSON.stringify(trace, null, 2), 'utf-8');
    console.log(`💾 Трейс сохранён: runs/${trace.runId}.json`);
    return file;
  } catch (err) {
    console.log(`⚠️  Не удалось сохранить трейс: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
