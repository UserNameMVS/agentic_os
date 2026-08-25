// Демо принципа «интеграция = конфиг»: инспектор читает тот же
// src/mcp/servers.config.ts, что и harness, и печатает статус каждого сервера.
//
// Использование: npm run mcp:inspect
import type { MCPServerStdio } from '@openai/agents';

import { createConfiguredMcpClients, isConfigEnabled } from '../src/mcp/connectServers';
import { MCP_SERVERS } from '../src/mcp/servers.config';

async function inspect(server: MCPServerStdio): Promise<void> {
  await server.connect();
  const tools = await server.listTools();
  console.log(`  🛠️  Инструменты (${tools.length}):`);
  for (const t of tools) {
    console.log(`    • ${t.name} — ${(t.description ?? '').split('\n')[0]}`);
  }

  // Ресурсы есть только у markdown-health; у остальных просто пусто.
  try {
    const resources = await server.listResources();
    if (resources.resources.length > 0) {
      console.log(
        `  📚 Ресурсы (${resources.resources.length}): ${resources.resources.map((r) => r.uri).join(', ')}`
      );
    }
  } catch {
    // Сервер без resources — нормально.
  }
  await server.close();
}

async function main(): Promise<void> {
  // Клиенты создаются один раз; подключаем и осматриваем по очереди.
  const clients = createConfiguredMcpClients();
  for (const config of MCP_SERVERS) {
    console.log(`\n=== ${config.name} ===`);
    if (!isConfigEnabled(config)) {
      const why = config.enableWhenEnv
        ? `enabled: false, нужен ${config.enableWhenEnv} в .env`
        : 'enabled: false';
      console.log(`⏭️  Пропущен (${why})`);
      continue;
    }
    const client = clients.find((c) => c.name === config.name)!;
    try {
      console.log('🔌 Подключаюсь…');
      await inspect(client.server);
      console.log('✅ OK');
    } catch (err) {
      console.log(`🚨 Не подключился: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

main().catch((err) => {
  console.error('💥 Ошибка inspect:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
