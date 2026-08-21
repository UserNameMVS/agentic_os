// Подсчёт итогового score и флага improved по истории раундов.
// Одна ответственность — агрегировать оценки ревью.
import type { RoundState } from './rounds';

export interface ScoreResult {
  // Итоговый score: последний одобренный раунд; если approve не было — последний раунд.
  finalScore: number;
  // Вырос ли score между первым и последним раундом.
  improved: boolean;
}

export function computeScore(rounds: readonly RoundState[]): ScoreResult {
  if (rounds.length === 0) {
    return { finalScore: 0, improved: false };
  }

  const approved = rounds.filter((r) => r.review.verdict === 'approve');
  const finalScore = approved.length
    ? approved[approved.length - 1].review.score
    : rounds[rounds.length - 1].review.score;

  const firstScore = rounds[0].review.score;
  const lastScore = rounds[rounds.length - 1].review.score;
  const improved = rounds.length > 1 && lastScore > firstScore;

  return { finalScore, improved };
}