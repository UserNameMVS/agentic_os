// Демо MCP-сервера: подключается как клиент и печатает его tools и resources.
//
// Использование: npm run mcp:inspect
// Альтернатива для ручной игры — MCP Inspector:
//   npx @modelcontextprotocol/inspector npm run mcp:server-raw
// (см. README, раздел «MCP»).
import { createMarkdownMcpServer } from '../src/mcp/markdownClient';

async function main(): Promise<void> {
  const server = createMarkdownMcpServer();
  console.log('🔌 Подключаюсь к markdown-health (stdio)...');
  await server.connect();

  const tools = await server.listTools();
  console.log(`\n🛠️  Инструменты (${tools.length}):`);
  for (const t of tools) {
    console.log(`  • ${t.name} — ${(t.description ?? '').split('\n')[0]}`);
    console.log(`    параметры: ${JSON.stringify(t.inputSchema)}`);
  }

  const resources = await server.listResources();
  console.log(`\n📚 Ресурсы (${resources.resources.length}):`);
  for (const r of resources.resources) {
    // Читаем каждый ресурс и печатаем превью — видно, что за данными стоит URI.
    const read = await server.readResource(r.uri);
    const first = read.contents[0];
    const text = first && 'text' in first ? String(first.text) : '';
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 96);
    console.log(`  • ${r.uri}${r.name ? ` (${r.name})` : ''}`);
    console.log(`    ${preview ? `${preview}…` : '(пусто)'}`);
  }

  await server.close();
  console.log('\n✅ Соединение закрыто.');
}

main().catch((err) => {
  console.error('💥 Ошибка inspect:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
