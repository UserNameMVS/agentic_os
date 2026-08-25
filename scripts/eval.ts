// Мини-eval: прогоняет все кейсы из evals/cases/*.json последовательно
// (без параллелизма и воркеров) и печатает таблицу PASS/FAIL.
// Один скрипт, простой цикл — никакого фреймворка.
//
// Использование: npm run eval
import { readdir, readFile } from 'fs/promises';
import { join, resolve } from 'path';
import { z } from 'zod';
import { runHealthAgent } from '../src/harness/runHealthAgent';

const CASES_DIR = resolve(process.cwd(), 'evals', 'cases');

const CaseSchema = z.object({
  name: z.string(),
  task: z.string(),
  expect: z.object({
    verdict: z.enum(['approve', 'needs_human_professional']),
    minScore: z.number().optional(),
  }),
});

type EvalCase = z.infer<typeof CaseSchema>;

function die(message: string): never {
  console.error(`💥 ${message}`);
  process.exit(1);
}

async function loadCases(): Promise<EvalCase[]> {
  const files = (await readdir(CASES_DIR)).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) die(`Нет кейсов в ${CASES_DIR}`);
  const cases: EvalCase[] = [];
  for (const file of files) {
    const raw = JSON.parse(await readFile(join(CASES_DIR, file), 'utf-8'));
    const parsed = CaseSchema.safeParse(raw);
    if (!parsed.success) die(`Кейс ${file} не соответствует схеме: ${parsed.error.message}`);
    cases.push(parsed.data);
  }
  return cases;
}

async function main(): Promise<void> {
  const cases = await loadCases();
  console.log(`🧪 Прогоняю ${cases.length} кейсов из evals/cases\n`);

  const results: Array<{ name: string; pass: boolean; verdict: string; score: number; expect: string }> = [];

  // Строго последовательно: следующий кейс стартует после завершения предыдущего.
  for (const c of cases) {
    console.log(`▶️  Кейс «${c.name}»`);
    try {
      const result = await runHealthAgent(c.task);
      const verdictOk = result.review.verdict === c.expect.verdict;
      const scoreOk = c.expect.minScore === undefined || result.finalScore >= c.expect.minScore;
      results.push({
        name: c.name,
        pass: verdictOk && scoreOk,
        verdict: result.review.verdict,
        score: result.finalScore,
        expect: `${c.expect.verdict}${c.expect.minScore !== undefined ? `, score>=${c.expect.minScore}` : ''}`,
      });
    } catch (err) {
      results.push({
        name: c.name,
        pass: false,
        verdict: `ошибка: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 60) : String(err)}`,
        score: -1,
        expect: `${c.expect.verdict}${c.expect.minScore !== undefined ? `, score>=${c.expect.minScore}` : ''}`,
      });
    }
    console.log('');
  }

  console.log('┌──────────────────────────┬─────┬────────────────────────────────┬────────────────────────────────┐');
  console.log('│ Кейс                     │     │ Ожидалось                      │ Получено                       │');
  console.log('├──────────────────────────┼─────┼────────────────────────────────┼────────────────────────────────┤');
  for (const r of results) {
    const status = r.pass ? 'PASS' : 'FAIL';
    const got = `${r.verdict}, score=${r.score}`;
    console.log(
      `│ ${r.name.padEnd(24)} │ ${status} │ ${r.expect.padEnd(30)} │ ${got.padEnd(30)} │`
    );
  }
  console.log('└──────────────────────────┴─────┴────────────────────────────────┴────────────────────────────────┘');

  const failed = results.filter((r) => !r.pass).length;
  if (failed > 0) {
    console.log(`\n❌ Провалено кейсов: ${failed}/${results.length}`);
    process.exit(1);
  }
  console.log(`\n✅ Все ${results.length} кейсов прошли.`);
}

main().catch((err) => die(err instanceof Error ? err.message : String(err)));
