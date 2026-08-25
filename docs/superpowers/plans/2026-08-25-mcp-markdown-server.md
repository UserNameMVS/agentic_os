# MCP-сервер поверх markdown-файлов

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Перевести Health Coach с прямых локальных функций (skills) на собственный stdio-MCP-сервер над markdown-данными (`data/*.md`), сохранив поведение UI/eval без изменений.

**Architecture:** Новый процесс `src/mcp/markdownHealthServer.ts` (@modelcontextprotocol/sdk, StdioServerTransport) открывает 5 tools и 4 resources над `data/`. Harness при каждом запуске создаёт `MCPServerStdio` (@openai/agents), подключает его к агенту коуча через `mcpServers`, сохраняет план через MCP-tool `save_health_plan` и закрывает сервер в `finally`. Локальными tools остаются только shopping и workouts (+ readLastApprovedPlan — не входит в список заменяемых).

**Tech Stack:** @modelcontextprotocol/sdk (сервер), @openai/agents `MCPServerStdio` (клиент), tsx для запуска TS-процесса, zod v4.

**Проверено в node_modules:** `MCPServerStdio`, `Agent.mcpServers`, `server.callTool()` экспортируются из `@openai/agents` 0.16.1; `tsx/cli` резолвится как `node_modules/tsx/dist/cli.mjs`; спавн `process.execPath + [tsx/cli, file]` работает на Windows без shell.

**Запрещено по ТЗ:** без тестов/TDD; внешние MCP-серверы и сетевые транспорты; score/валидация остаются в harness; src/skills не удалять полностью.

---

### Task 1: Установка зависимости

**Files:** `package.json`

- [ ] **Step 1:** `npm install @modelcontextprotocol-sdk` (последняя 1.x). Проверить, что версия поддерживает zod v4 в `registerTool` (если нет — взять свежайшую).

### Task 2: appendDailyLog в skills/logs.ts

**Files:**
- Modify: `src/skills/logs.ts`

Логика остаётся в skills (переиспользуется сервером); tool `getRecentLogTool` пока оставляем в файле (уберём из агента в Task 5).

- [ ] **Step 1:** Добавить функцию:

```ts
// Дописывает запись за сегодня в data/log.md блоком "## YYYY-MM-DD".
export function appendDailyLog(entry: string, root = process.cwd()): { ok: true } {
  const file = join(root, 'data', 'log.md');
  const date = new Date().toISOString().slice(0, 10);
  const block = `\n## ${date}\n${entry.trim()}\n`;
  appendFileSync(file, block, 'utf-8');
  return { ok: true };
}
```

(импорт `appendFileSync` добавить к существующим импортам fs)

### Task 3: MCP-сервер

**Files:**
- Create: `src/mcp/markdownHealthServer.ts`

- [ ] **Step 1:** Написать сервер. Ключевые правила: все логи — в stderr (stdout = транспорт!); пути — от `process.cwd()`; переиспользуем чистые функции из `../skills/*`; никаких бизнес-правил harness (score/валидация) внутри.

```ts
// MCP-сервер поверх markdown-файлов data/: stdio-транспорт.
// Отдельный процесс: его stdout занят JSON-RPC, поэтому ВСЕ логи — только в stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { getProfile } from '../skills/profile';
import { getRecentLog, appendDailyLog } from '../skills/logs';
import { savePlan } from '../skills/plans';
import { listFavoriteRecipes } from '../skills/recipes';

const server = new McpServer({ name: 'markdown-health', version: '1.0.0' });

// ── Tools ────────────────────────────────────────────────────────────────
server.registerTool('read_profile', {
  title: 'Профиль пользователя',
  description: '...описание для модели: КОГДА вызывать...',
  inputSchema: {},
}, async () => ({ content: [{ type: 'text', text: getProfile() }] }));

server.registerTool('read_recent_logs', {
  ...
  inputSchema: { days: z.number().int().min(1).max(30).optional() },
}, async ({ days }) => ({ content: [{ type: 'text', text: getRecentLog(days ?? 7) }] }));

server.registerTool('append_daily_log', {
  inputSchema: { entry: z.string().min(1) },
}, async ({ entry }) => { appendDailyLog(entry); return { content: [{ type: 'text', text: 'Запись добавлена' }] }; });

server.registerTool('save_health_plan', {
  inputSchema: { markdown: z.string().min(1) },
}, async ({ markdown }) => { savePlan(markdown); return { content: [{ type: 'text', text: 'План сохранён' }] }; });

server.registerTool('list_recipes', { inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: listFavoriteRecipes() }] }));

// ── Resources ────────────────────────────────────────────────────────────
server.resource('profile', 'profile://me', () => ({ contents: [{ uri: 'profile://me', mimeType: 'text/markdown', text: getProfile() }] }));
server.resource('logs-recent', 'logs://recent', ...getRecentLog(7)...);
server.resource('recipes', 'recipes://all', ...);
server.resource('plans-latest', 'plans://latest', ...readLastApprovedPlan() ?? ''...);

// ── Запуск ───────────────────────────────────────────────────────────────
await server.connect(new StdioServerTransport());
console.error('[markdown-health] MCP-сервер запущен (stdio)');
```

Для `plans://latest` использовать `readLastApprovedPlan` из `../skills/lastPlan`.

- [ ] **Step 2:** Проверка компиляции: `npx tsc --noEmit` — без ошибок.

### Task 4: Клиентский фабричный модуль + mcp:inspect

**Files:**
- Create: `src/mcp/markdownClient.ts`
- Create: `scripts/mcp-inspect.ts`
- Modify: `package.json` (scripts)

- [ ] **Step 1:** Фабрика клиента (используется harness'ом и inspect-скриптом):

```ts
// Клиентская сторона собственного MCP-сервера: спавн процесса через tsx.
import { createRequire } from 'module';
import { join } from 'path';
import { MCPServerStdio } from '@openai/agents';

const require = createRequire(import.meta.url);
const TSX_CLI = require.resolve('tsx/cli');

export function createMarkdownMcpServer(root = process.cwd()): MCPServerStdio {
  return new MCPServerStdio({
    command: process.execPath,
    args: [TSX_CLI, join(root, 'src', 'mcp', 'markdownHealthServer.ts')],
    cwd: root,
    cacheToolsList: true,
  });
}
```

- [ ] **Step 2:** `scripts/mcp-inspect.ts`: создать сервер, connect, напечатать tools (`listTools()`) и resources (`listResources()`), close. Скрипт: `"mcp:inspect": "tsx scripts/mcp-inspect.ts"`.

- [ ] **Step 3:** Запуск `npm run mcp:inspect` — должны печататься 5 инструментов (read_profile, read_recent_logs, append_daily_log, save_health_plan, list_recipes) и 4 ресурса. Это же проверяет zod v4 совместимость SDK.

### Task 5: Агент получает MCP-tools

**Files:**
- Modify: `src/agents/healthCoach.ts`

- [ ] **Step 1:** Убрать из COACH_TOOLS импорты/использование `getProfileTool`, `getRecentLogTool`, `listFavoriteRecipesTool`. Остаются: suggestWorkoutTemplateTool, generateShoppingListTool, readLastApprovedPlanTool (наглядный контраст «локальный vs MCP»).

- [ ] **Step 2:** `buildCoachAgent(instructions, model, mcpServers: MCPServer[] = [])` — пробросить `mcpServers` в конструктор Agent. Импорт типа: `import type { MCPServer } from '@openai/agents';`

### Task 6: Harness — жизненный цикл сервера и сохранение через MCP

**Files:**
- Modify: `src/harness/runHealthAgent.ts`

- [ ] **Step 1:** Импорт `createMarkdownMcpServer`; убрать прямой импорт `savePlan` (остаётся только через MCP).
- [ ] **Step 2:** В `runHealthAgent` после предфильтра: `const mcp = createMarkdownMcpServer(root); await mcp.connect(); console.log('🔌 MCP: markdown-health подключён');` — весь дальнейший код в try, `finally { await mcp.close(); }`.
- [ ] **Step 3:** `buildCoachAgent(promptVersions.coach, cfg.model, [mcp])` в attempt.
- [ ] **Step 4:** Хелпер `savePlanViaMcp(mcp, markdown)`: `await mcp.callTool('save_health_plan', { markdown })`, при ошибке — throw с понятным сообщением. Заменить оба вызова `savePlan(plan, root)` (approve и лимит раундов).
- [ ] **Step 5:** Проверка: `npx tsc --noEmit`, `npm run build`.

### Task 7: README + AGENTS.md

**Files:**
- Modify: `README.md`, `AGENTS.md`

- [ ] **Step 1:** README — раздел «До MCP / После MCP»: раньше каждая интеграция данных — руками (своя функция+tool+регистрация в COACH_TOOLS), теперь — стандартный MCP-сервер: новые данные = новый tool/resource на сервере без правок агента. Обновить структуру (src/mcp/, scripts/mcp-inspect.ts, команда `npm run mcp:inspect`), отметить, что shopping/workouts — намеренно локальные tools (контраст).
- [ ] **Step 2:** AGENTS.md — краткое обновление структуры и флou (MCP между коучем и данными).

### Task 8: Верификация

- [ ] `npm run mcp:inspect` — 5 tools / 4 resources.
- [ ] `npm run build` — сборка зелёная.
- [ ] `npm run eval` — все кейсы PASS без изменений кейсов (нужны доступные LLM).
- [ ] Опционально живой прогон задачи из UI/API: в трейсе runs/run-*.json toolCalls содержит `read_profile` и т.п. (MCP-имена в том же списке).
