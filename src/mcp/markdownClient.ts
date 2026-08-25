// Клиентская сторона собственного MCP-сервера markdown-health.
//
// Сервер запускается отдельным процессом: `node --import tsx <file>` компилирует TS
// на лету (рекомендованный tsx способ запуска без глобальной установки). Жизненный
// цикл (connect/close) контролирует harness в runHealthAgent.ts.
//
// ВАЖНО: имя пакета tsx живёт ТОЛЬКО в строковом аргументе спавна — никаких
// import/require.resolve('tsx'). Иначе бандлер Next.js (Turbopack) попытается
// втащить tsx и его бинарный esbuild в серверную сборку и упадёт.
import { join } from 'path';
import { MCPServerStdio } from '@openai/agents';

export type MarkdownMcpClientOptions = {
  // Whitelist инструментов, доступных через это подключение. Используется, чтобы
  // НЕ отдавать модели save_health_plan: сохранение плана — решение harness.
  allowedTools?: string[];
};

export function createMarkdownMcpServer(
  root = process.cwd(),
  options: MarkdownMcpClientOptions = {}
): MCPServerStdio {
  return new MCPServerStdio({
    command: process.execPath,
    args: ['--import', 'tsx', join(root, 'src', 'mcp', 'markdownHealthServer.ts')],
    cwd: root,
    // Список инструментов статичен — кэшируем, чтобы не дёргать listTools каждый раунд.
    cacheToolsList: true,
    toolFilter: options.allowedTools
      ? { allowedToolNames: options.allowedTools }
      : undefined,
  });
}
