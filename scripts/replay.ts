// Replay: прогон задачи из старого трейса через текущий runHealthAgent
// и печать сравнения «старый vs новый» — видно, что изменилось после правки
// промпта или модели.
//
// Использование: npm run replay runs/run-XXX.json
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import type { RunTrace } from '../src/harness/traceRun';
import { runHealthAgent } from '../src/harness/runHealthAgent';

function die(message: string): never {
  console.error(`💥 ${message}`);
  process.exit(1);
}

function fmtRounds(rounds: Array<{ round: number; review: { verdict: string; score: number } }>): string {
  return rounds.map((r) => `${r.round}:${r.review.verdict}@${r.review.score}`).join(' → ') || '—';
}

function fmtToolCalls(toolCalls: string[]): string {
  return toolCalls.length ? toolCalls.join(', ') : '—';
}

function fmtVersions(promptVersions: { coach: string; reviewer: string }): string {
  return `coach:${promptVersions.coach} reviewer:${promptVersions.reviewer}`;
}

function fmtModel(model: { coach: string; reviewer: string }): string {
  return `coach:${model.coach} reviewer:${model.reviewer}`;
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  if (!arg) die('Укажи путь к трейсу: npm run replay runs/run-XXX.json');

  const file = resolve(process.cwd(), arg);
  let trace: RunTrace;
  try {
    trace = JSON.parse(await readFile(file, 'utf-8')) as RunTrace;
  } catch (err) {
    die(`Не удалось прочитать трейс ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!trace.task) die('В трейсе нет поля task — переиграть нечего.');

  console.log(`🔁 Replay трейса: ${file}`);
  console.log(`   Задача: ${trace.task}`);
  console.log(`   Создан: ${trace.createdAt}\n`);

  const result = await runHealthAgent(trace.task);

  // Сравнение по ключевым осям: вердикт, score, раунды, инструменты, версии промптов, модель.
  const rows: Array<{ label: string; oldValue: string; newValue: string }> = [
    {
      label: 'verdict',
      oldValue: trace.verdict,
      newValue: result.review.verdict,
    },
    {
      label: 'score',
      oldValue: String(trace.finalScore),
      newValue: String(result.finalScore),
    },
    {
      label: 'раунды',
      oldValue: fmtRounds(trace.rounds),
      newValue: fmtRounds(result.rounds),
    },
    {
      label: 'toolCalls',
      oldValue: fmtToolCalls(trace.toolCalls),
      newValue: fmtToolCalls(result.toolCalls),
    },
    {
      label: 'promptVersions',
      oldValue: fmtVersions(trace.promptVersions),
      newValue: fmtVersions(result.promptVersions),
    },
    {
      label: 'модель',
      oldValue: fmtModel(trace.model),
      newValue: fmtModel(result.providers),
    },
  ];

  console.log('\n📊 Сравнение (старый → новый):');
  for (const r of rows) {
    const changed = r.oldValue !== r.newValue ? ' 🔄' : '';
    console.log(`   ${r.label.padEnd(16)} ${r.oldValue}  →  ${r.newValue}${changed}`);
  }
}

main().catch((err) => die(err instanceof Error ? err.message : String(err)));
