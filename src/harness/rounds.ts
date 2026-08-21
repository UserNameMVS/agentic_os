// Состояние раундов: один раунд (plan + review) и история всех раундов.
// Одна ответственность — накапливать и отдавать историю цикла.
import type { Review } from './validateReview';

export interface RoundState {
  round: number;
  plan: string;
  review: Review;
}

export class RoundsTracker {
  private items: RoundState[] = [];

  add(round: number, plan: string, review: Review): void {
    this.items.push({ round, plan, review });
  }

  // Копия истории, чтобы внешний код не мог мутировать внутреннее состояние.
  get all(): RoundState[] {
    return [...this.items];
  }

  get count(): number {
    return this.items.length;
  }

  last(): RoundState | null {
    return this.items.length ? this.items[this.items.length - 1] : null;
  }
}