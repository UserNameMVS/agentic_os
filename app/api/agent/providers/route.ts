import { NextResponse } from 'next/server';
import { listProviders } from '@/src/harness/providers';

// listProviders читает process.env и cooldown-состояние — только Node.js runtime.
export const runtime = 'nodejs';

// Статус всех провайдеров для селектора в UI (без ключей и baseURL).
export async function GET() {
  return NextResponse.json({ providers: listProviders() });
}
