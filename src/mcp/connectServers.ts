// Фабричная сторона MCP-подключений: читает src/mcp/servers.config.ts, создаёт
// клиенты для включённых серверов и поднимает их одним вызовом connectMcpServers.
//
// Отказоустойчивость (@openai/agents >= 0.16):
//   dropFailed: true — упавший внешний сервер исключается из active, запуск живёт;
//   markdown-health критичен — после подключения проверяем его наличие явно.
import { mkdir } from 'fs/promises';
import { join } from 'path';
import { MCPServerStdio, connectMcpServers } from '@openai/agents';

import { MARKDOWN_HEALTH_NAME, MCP_SERVERS, type McpServerConfig } from './servers.config';

export type ConfiguredMcpClient = {
  name: string;
  config: McpServerConfig;
  server: MCPServerStdio;
};

// {root} → путь проекта; {env:NAME} → значение переменной (пусто, если нет).
export function resolveTemplate(value: string, root: string): string {
  return value
    .replaceAll('{root}', root)
    .replace(/\{env:([A-Za-z0-9_]+)\}/g, (_m, envName: string) => process.env[envName] ?? '');
}

// Включён ли сервер: явный enabled ИЛИ enableWhenEnv со значением в окружении.
// Не включённый сервер пропускается молча (только лог) — ничего не ломает.
export function isConfigEnabled(config: McpServerConfig): boolean {
  if (config.enabled) return true;
  return Boolean(config.enableWhenEnv?.trim() && process.env[config.enableWhenEnv]?.trim());
}

// Создание клиентов без подключения — используется инспектором (scripts/mcp-inspect.ts).
export function createConfiguredMcpClients(root = process.cwd()): ConfiguredMcpClient[] {
  return MCP_SERVERS.filter(isConfigEnabled).map((config) => ({
    name: config.name,
    config,
    server: new MCPServerStdio({
      // Явное уникальное имя ОБЯЗАТЕЛЬНО: дефолт SDK — `stdio: <command>`, и два
      // сервера с одной командой (например, npx) получили бы общий ключ кэша tools
      // mcpToolCache — один сервер видел бы чужой список tools.
      name: config.name,
      command: resolveTemplate(config.command, root),
      args: config.args.map((a) => resolveTemplate(a, root)),
      env: config.env
        ? Object.fromEntries(
            Object.entries(config.env).map(([k, v]) => [k, resolveTemplate(v, root)])
          )
        : undefined,
      cwd: root,
      cacheToolsList: true,
      toolFilter: config.allowedTools
        ? { allowedToolNames: [...config.allowedTools] }
        : undefined,
    }),
  }));
}

export type ConnectedMcp = {
  // Результат connectMcpServers: close(), active, failed, errors.
  handle: Awaited<ReturnType<typeof connectMcpServers>>;
  clients: ConfiguredMcpClient[];
  // Клиенты, чьи серверы реально подключились.
  activeClients: ConfiguredMcpClient[];
  // Экземпляр сервера по имени конфига (для harness: save_health_plan идёт в markdown-health).
  byName: (name: string) => MCPServerStdio | undefined;
  // Карта: имя tool → источник ([weather], [filesystem]…), по listTools() активных.
  toolSources: Map<string, string>;
};

export async function connectConfiguredMcpServers(root = process.cwd()): Promise<ConnectedMcp> {
  // filesystem-сервер падает на несуществующей разрешённой папке — гарантируем plans/.
  await mkdir(join(root, 'plans'), { recursive: true });

  const clients = createConfiguredMcpClients(root);
  const skipped = MCP_SERVERS.filter((c) => !isConfigEnabled(c)).map((c) => c.name);
  if (skipped.length > 0) {
    console.log(`⏭️  MCP: пропущены (выключены или нет токена): ${skipped.join(', ')}`);
  }
  console.log(`🔌 MCP: подключаю ${clients.length} сервер(ов): ${clients.map((c) => c.name).join(', ')}`);

  const handle = await connectMcpServers(
    clients.map((c) => c.server),
    {
      strict: false,          // падение внешнего сервера не бросает исключение…
      dropFailed: true,       // …и выпавший сервер убирается из active
      connectInParallel: true,
      connectTimeoutMs: 60_000, // первый npx -y может качать пакет
      closeTimeoutMs: 5_000,
    }
  );

  const activeServers = new Set(handle.active);
  const activeClients = clients.filter((c) => activeServers.has(c.server));
  for (const failed of handle.failed) {
    const err = handle.errors.get(failed);
    console.log(
      `⚠️  MCP: сервер «${failed.name}» не подключился (${err?.message ?? 'причина неизвестна'})`
    );
  }

  const markdown = clients.find((c) => c.name === MARKDOWN_HEALTH_NAME);
  if (!markdown || !activeServers.has(markdown.server)) {
    await handle.close().catch(() => {});
    throw new Error(`Критичный MCP-сервер «${MARKDOWN_HEALTH_NAME}» не подключился`);
  }

  // Динамическая карта tool → источник: никаких хардкодов имён tools.
  const toolSources = new Map<string, string>();
  await Promise.all(
    activeClients.map(async (client) => {
      try {
        const tools = await client.server.listTools();
        for (const tool of tools) toolSources.set(tool.name, client.name);
      } catch (err) {
        console.log(
          `⚠️  MCP: не получил список tools у «${client.name}»: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })
  );

  const byNameMap = new Map(clients.map((c) => [c.name, c.server] as const));
  return {
    handle,
    clients,
    activeClients,
    byName: (name) => byNameMap.get(name),
    toolSources,
  };
}
