import { NextResponse } from 'next/server';
import { runHealthAgent } from '@/src/harness/runHealthAgent';
import type { ProviderId } from '@/src/harness/providers';

// runHealthAgent работает с файловой системой (data/) — только Node.js runtime.
export const runtime = 'nodejs';

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

// Выбор провайдера из UI: 'auto' (цепочка из .env) или конкретный id.
function providerChoice(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  return v.length > 0 ? v : undefined;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const task = typeof body?.task === 'string' ? body.task.trim() : '';

    if (!task) {
      return NextResponse.json({ error: 'Поле task обязательно' }, { status: 400 });
    }

    const result = await runHealthAgent(task, {
      maxRounds: positiveNumber(body?.maxRounds),
      minRounds: positiveNumber(body?.minRounds),
      approveThreshold: positiveNumber(body?.approveThreshold),
      provider: providerChoice(body?.provider) as ProviderId | 'auto' | undefined,
    });
    return NextResponse.json(result);
  } catch (err: any) {
    console.error('💥 Ошибка в /api/agent/run:', err);
    return NextResponse.json(
      { error: err?.message ?? 'Внутренняя ошибка сервера' },
      { status: 500 }
    );
  }
}