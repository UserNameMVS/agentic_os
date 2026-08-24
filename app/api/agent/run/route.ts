import { NextResponse } from 'next/server';
import { runHealthAgent } from '@/src/harness/runHealthAgent';

// runHealthAgent работает с файловой системой (data/) — только Node.js runtime.
export const runtime = 'nodejs';

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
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