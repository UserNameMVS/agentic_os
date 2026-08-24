// Сохранение итогового плана в data/output.md.
//
// ВАЖНО (почему это НЕ инструмент агента):
// savePlan вызывает НЕ Health Coach, а harness — и только после того, как Safety Reviewer
// вернул verdict === 'approve' (или наступил лимит раундов). Причина: если бы коуч мог
// писать план в любой момент, он мог бы сохранить версию, ещё не прошедшую проверку
// безопасности. Решение о персистентности — продуктовое, и его принимает harness, а не
// модель. Поэтому plans.ts экспортирует голую функцию, а не tool(), и она не попадает
// в список инструментов агента в healthCoach.ts.
import { writeFileSync } from 'fs';
import { join } from 'path';

// Пишет markdown в data/output.md и возвращает признак успеха.
export function savePlan(markdown: string, root = process.cwd()): { ok: true } {
  writeFileSync(join(root, 'data', 'output.md'), markdown, 'utf-8');
  return { ok: true };
}