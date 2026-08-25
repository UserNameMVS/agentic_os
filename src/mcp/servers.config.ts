// Декларативный реестр MCP-серверов Wellness Agent.
// Добавление нового сервера = новая запись в MCP_SERVERS, ноль правок harness.
//
// Шаблоны значений (резолвятся в connectServers.ts):
//   {root}     — корень проекта (process.cwd());
//   {env:NAME} — значение переменной окружения NAME (пустая строка, если нет).
//
// Guardrails — принцип «промпт — просьба, конфиг — стена»:
//   filesystem получает ТОЛЬКО data/ и plans/ аргументами запуска процесса;
//   notion поднимается только при наличии NOTION_TOKEN (права ограничены
//     самой integration — ей выдана одна страница «Wellness»);
//   weather read-only по природе API — ограничений не требует
//     (не все серверы одинаково опасны).
export type McpServerConfig = {
  // Источник tools для префиксов в трейсах/UI: [markdown-health], [filesystem]…
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
  // Автовключение при наличии значения в .env: enabled=false + enableWhenEnv='NOTION_TOKEN'
  // означает «выключен по умолчанию, поднимается сам, когда токен появится».
  enableWhenEnv?: string;
  // Whitelist tools этого подключения (toolFilter): например, модели не отдаётся
  // save_health_plan — сохранением плана управляет harness.
  allowedTools?: string[];
};

export const MARKDOWN_HEALTH_NAME = 'markdown-health';

// Коучу НЕ отдаётся save_health_plan: решение о сохранении принимает harness.
const MARKDOWN_HEALTH_TOOLS = [
  'read_profile',
  'read_recent_logs',
  'append_daily_log',
  'list_recipes',
];

export const MCP_SERVERS: McpServerConfig[] = [
  {
    name: MARKDOWN_HEALTH_NAME,
    command: process.execPath,
    args: ['--import', 'tsx', '{root}/src/mcp/markdownHealthServer.ts'],
    enabled: true,
    allowedTools: MARKDOWN_HEALTH_TOOLS,
  },
  {
    name: 'filesystem',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '{root}/data', '{root}/plans'],
    enabled: true,
    // Least privilege + компактный контекст: коучу нужны только чтение, запись
    // и проверка границ. Полные схемы всех 14 tools не влезают в дешёвые модели.
    allowedTools: ['list_allowed_directories', 'read_file', 'write_file', 'list_directory'],
  },
  {
    name: 'weather',
    command: 'npx',
    args: ['-y', 'open-meteo-mcp-server'],
    enabled: true,
    // Из 17 tools сервера коучу нужны только два: геокодинг города и прогноз.
    // Остальные (архивы, море, климат…) только раздували список схем и путали
    // модели — те начинали выдумывать имена tools. Это фильтр подключения,
    // а не обёртка: агент вызывает tools как есть.
    allowedTools: ['geocoding', 'weather_forecast'],
  },
  {
    name: 'notion',
    command: 'npx',
    args: ['-y', '@notionhq/notion-mcp-server'],
    // @notionhq/notion-mcp-server читает креды из OPENAPI_MCP_HEADERS (JSON-строка).
    env: {
      OPENAPI_MCP_HEADERS:
        '{"Authorization":"Bearer {env:NOTION_TOKEN}","Notion-Version":"2022-06-28"}',
    },
    enabled: false,
    enableWhenEnv: 'NOTION_TOKEN',
  },
];
