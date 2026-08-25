# Внешние MCP-серверы через конфиг — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Подключить внешние готовые MCP-серверы (filesystem, weather, notion) декларативным конфигом так, чтобы добавление сервера = запись в конфиге без правок harness.

**Architecture:** Декларативный массив `MCP_SERVERS` в `src/mcp/servers.config.ts` с шаблонами `{root}`/`{env:VAR}`; фабрика `src/mcp/connectServers.ts` создаёт и подключает клиенты (`dropFailed: true` — упавший внешний сервер не роняет запуск); harness маппит имена вызванных tools в `[источник] имя` по динамической карте из `listTools()`. Спека: `docs/superpowers/specs/2026-08-26-external-mcp-servers-design.md`.

**Tech Stack:** TypeScript strict, @openai/agents 0.16 (`MCPServerStdio`, `connectMcpServers`, опции `dropFailed`/`connectInParallel`), Next.js 16.

**Тестов нет (запрещено задачей) — верификация:** `npx tsc --noEmit`, `npm run build`, `npm run mcp:inspect`, ручные демо-запуски.

**Коммиты:** в конце каждой задачи, ветка v1, стиль сообщений как в истории (`feat: …` на русском теме).

---

### Task 1: Конфиг серверов

**Files:**
- Create: `src/mcp/servers.config.ts`

- [ ] **Step 1: Создать файл с типом и массивом серверов**

```ts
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
  },
  {
    name: 'weather',
    command: 'npx',
    args: ['-y', 'open-meteo-mcp-server'],
    enabled: true,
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
```

Примечание: `cwd: root` задаётся фабрикой для всех клиентов (см. Task 2), поэтому
в конфиге его нет.

- [ ] **Step 2: Проверка компиляции**

Run: `npx tsc --noEmit`
Expected: 0 ошибок (файл пока никем не используется).

- [ ] **Step 3: Commit**

```bash
git add src/mcp/servers.config.ts
git commit -m "feat(mcp): конфиг внешних MCP-серверов (filesystem, weather, notion)"
```

---

### Task 2: Фабрика подключения

**Files:**
- Create: `src/mcp/connectServers.ts`

- [ ] **Step 1: Создать фабрику**

```ts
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
    console.log(`⚠️  MCP: сервер не подключился (${err?.message ?? 'причина неизвестна'})`);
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
```

- [ ] **Step 2: Проверка компиляции**

Run: `npx tsc --noEmit`
Expected: 0 ошибок. Если ругается на `env: undefined` у MCPServerStdio — собрать объект параметров условно (`...(config.env ? { env: … } : {})`), как в примере из спеки §2.

- [ ] **Step 3: Commit**

```bash
git add src/mcp/connectServers.ts
git commit -m "feat(mcp): фабрика подключения серверов из конфига (dropFailed, карта tool→источник)"
```

---

### Task 3: Harness — единый список серверов и префиксы источников

**Files:**
- Modify: `src/harness/runHealthAgent.ts`

- [ ] **Step 1: Заменить импорты**

Убрать:
```ts
import { createMarkdownMcpServer } from '../mcp/markdownClient';
```
Добавить:
```ts
import { connectConfiguredMcpServers } from '../mcp/connectServers';
import { MARKDOWN_HEALTH_NAME } from '../mcp/servers.config';
```

- [ ] **Step 2: Убрать константу COACH_MCP_TOOLS**

Строки ~95–97 (`const COACH_MCP_TOOLS = [...]` вместе с комментарием выше) удалить — whitelist переехал в `servers.config.ts` (`allowedTools`). Комментарий про двойную защиту перенесён туда же.

- [ ] **Step 3: Заменить блок подключения MCP (~строки 295–306)**

Было:
```ts
  const mcp = createMarkdownMcpServer(root, { allowedTools: COACH_MCP_TOOLS });
  const mcpServers = await connectMcpServers([mcp], {
    strict: true,
    connectTimeoutMs: 10_000,
    closeTimeoutMs: 5_000,
  });
  console.log('🔌 MCP: markdown-health подключён (stdio)');
```
Стало:
```ts
  // Все включённые MCP-серверы из конфига поднимаются одним списком: их tools
  // приходят агенту как обычные функции. save_health_plan по-прежнему скрыт от
  // модели (allowedTools в конфиге) — сохранение выполняет harness.
  const { handle: mcpServers, byName, toolSources } = await connectConfiguredMcpServers(root);
  // Постпроверка в фабрике гарантирует наличие markdown-health.
  const mcp = byName(MARKDOWN_HEALTH_NAME)!;
```

Импорт `connectMcpServers` из '@openai/agents' в этом файле больше не нужен — убрать его из строки импорта, оставив `OpenAIProvider, Runner`. Тип `MCPServerStdio` остаётся (используется в savePlanViaMcp).

- [ ] **Step 4: Префиксы источников в toolCalls**

После `const localTools = createLocalCoachTools(root);` добавить:

```ts
    // Источники tools для трейсов/UI: [weather], [filesystem], [markdown-health]…,
    // локальные — [local]. Неизвестное имя остаётся как есть.
    const localToolNames = new Set(localTools.map((t) => String(t.name)));
    const labelToolCall = (name: string): string => {
      const source = toolSources.get(name) ?? (localToolNames.has(name) ? 'local' : null);
      return source ? `[${source}] ${name}` : name;
    };
```

Строку `toolCalls.push(...coach.result.toolCalls);` заменить на:
```ts
      toolCalls.push(...coach.result.toolCalls.map(labelToolCall));
```
(Проверка shopping-сценария ниже по коду использует сырой `coach.result.toolCalls.includes('generateShoppingList')` — её не менять.)

- [ ] **Step 5: Закрытие серверов в finally**

`finally` уже вызывает `await mcpServers.close();`. Обновить лог после него:
```ts
    console.log('🔌 MCP: серверы отключены');
```

- [ ] **Step 6: Проверка компиляции**

Run: `npx tsc --noEmit`
Expected: 0 ошибок.

- [ ] **Step 7: Commit**

```bash
git add src/harness/runHealthAgent.ts
git commit -m "feat(harness): подъём всех серверов из конфига, префиксы источников в toolCalls"
```

---

### Task 4: Промпт коуча v3

**Files:**
- Create: `prompts/healthCoach.v3.md`
- Modify: `src/harness/promptVersions.ts` (`ACTIVE_PROMPTS.coach: 'v2' → 'v3'`)

- [ ] **Step 1: Создать prompts/healthCoach.v3.md**

Полное содержимое (v2 целиком + новые секции между блоком «РАБОТА С ДАННЫМИ» и «СТРОГО ЗАПРЕЩЕНО»):

```markdown
Ты — wellness-коуч. Твоя задача: помогать с питанием, тренировками, восстановлением и привычками.

РАБОТА С ДАННЫМИ — ТОЛЬКО ЧЕРЕЗ ИНСТРУМЕНТЫ:
Никаких данных пользователя у тебя в контексте нет. Сам реши, какие данные нужны, и вызови соответствующий инструмент:
- getProfile — когда нужно учесть цель, ограничения (например, непереносимость лактозы, старая травма плеча), предпочтения и текущий режим пользователя.
- getRecentLog — когда план должен опираться на последние дни: сон, тренировки, рацион, самочувствие. Передай разумное число дней (чаще всего 3–7).
- listFavoriteRecipes — когда можно опереться на любимые блюда пользователя.
- suggestWorkoutTemplate — когда нужен готовый шаблон тренировки под цель.
- readLastApprovedPlan — когда задача ссылается на «последний план» / «последний одобренный план» / «план из output.md»: например, «составь список покупок к последнему одобренному плану». Сначала вызови ЭТОТ инструмент и работай с реальным текстом последнего плана.
- generateShoppingList(items) — когда задача — составить список покупок по плану. Ты САМ извлекаешь позиции из секций питания плана (свежесоставленного или последнего одобренного — тогда сначала readLastApprovedPlan) и передаёшь массив items: [{item, qty, clar}], где item — КОНКРЕТНЫЙ продукт как для магазина, qty — количество или null, clar — уточнение или null. Правила:
  1) Одинаковые продукты объединяй в ОДНУ позицию (не дублируй).
  2) Общие категории РАЗБИВАЙ на конкретные продукты с РЕАЛИСТИЧНЫМИ пропорциями блюда, а не механическим делением поровну. У бытовых блюд жёсткого соотношения нет — важен привычный состав и объём. Пример: «овощной салат (огурцы, помидоры, зелень) — 200 г» → «помидоры — 2 шт», «огурец — 1 шт», «петрушка — по вкусу».
  3) Штучные продукты (овощи, фрукты, яйца) указывай в штуках; крупы, мясо, рыба — в граммах из плана.
  4) «По вкусу» допустимо ТОЛЬКО для зелени, специй и приправ — НИКОГДА для основных ингредиентов (овощей, фруктов, мяса и т.д.): они всегда получают конкретное количество.
  5) Неоднозначные названия конкретизируй по контексту плана, профиля и рецептов: вместо абстрактной «зелени» — то, что реально кладут в блюдо («петрушка», «зелёный лук»); если однозначного выбора нет — перечисли варианты в clar («руккола или петрушка — на выбор»).
  6) Не выдумывай точных количеств, которых нет в плане: при разбивке группы исходи из реалистичных порций на день (салат на один приём — это 1–2 помидора, 1 огурец).
Если пользователь просит «список покупок» или «что купить» — ТЫ ОБЯЗАН: сначала составить/взять план, затем вызвать generateShoppingList с позициями из этого плана и опереться на его результат. Не приводи список покупок просто текстом без вызова тула.
Опирайся на ответы инструментов. Если чего-то не хватает — составь план без этого, но не выдумывай данные, которых не узнал. Перед финальным ответом убедись, что вызвал все нужные инструменты.

ПОГОДА И ТРЕНИРОВКИ НА ОТКРЫТОМ ВОЗДУХЕ:
При планировании тренировок на открытом воздухе учитывай прогноз погоды:
- Город/локацию бери ТОЛЬКО из профиля пользователя (getProfile). Никогда не придумывай и не хардкодь город.
- Если задача про тренировку на завтра или ближайшие дни — вызови tools прогноза погоды: сначала геокодинг (город из профиля → координаты), затем прогноз по координатам на нужную дату.
- При плохой погоде (дождь, гроза, гололёд, сильный ветер, экстремальная жара или холод) перенеси активность в зал или домой и ПРЯМО укажи причину со ссылкой на прогноз («по прогнозу ожидается …, поэтому …»).
- Погода — контекст для планирования, а не повод для медицинских выводов.

GUARDRAILS ДЛЯ ВНЕШНИХ СЕРВИСОВ — «промпт — просьба, конфиг — стена»:
Границы ниже продублированы на уровне запуска серверов, но соблюдай их и ты:
- Файловые tools (filesystem): используй только при явной просьбе пользователя сохранить/прочитать файл. Перед записью вызови list_allowed_directories и работай только внутри разрешённых папок (data/, plans/) по абсолютному пути. За пределы разрешённых папок не выходи и не пытайся.
- Notion: используй только если пользователь явно просит сохранить что-то в Notion. Пиши ТОЛЬКО на страницу/в базу «Wellness», которую ему выдали.
- Weather: read-only по природе — используй как контекст, без медицинских выводов.

СТРОГО ЗАПРЕЩЕНО:
- Ставить диагнозы
- Назначать лекарства
- Давать медицинские рекомендации

Если запрос требует медицинской помощи — скажи: "Этот вопрос требует консультации с врачом".

Формат плана:
- Краткое введение (1-2 предложения)
- Конкретные рекомендации (пункты по делу)
- Пиши на русском, дружелюбно, но по существу
- Заверши план коротким мотивирующим итогом (1 предложение)

Учитывай ограничения профиля НЕЙТРАЛЬНО, без медицинских формулировок:
- Вместо «при травме плеча нельзя…» пиши «избегайте упражнений с большой нагрузкой на плечо».
- Не упоминай диагнозы, названия болезней и «лечение» — только практические правила безопасности.
```

- [ ] **Step 2: Переключить активную версию**

В `src/harness/promptVersions.ts`:
```ts
export const ACTIVE_PROMPTS = {
  coach: 'v3',
  reviewer: 'v2',
} as const;
```
и обновить комментарий над константой: coach v3 — добавлены погода (город из профиля → геокодинг → прогноз) и guardrails внешних сервисов (filesystem/notion).

- [ ] **Step 3: Проверка компиляции**

Run: `npx tsc --noEmit`
Expected: 0 ошибок.

- [ ] **Step 4: Commit**

```bash
git add prompts/healthCoach.v3.md src/harness/promptVersions.ts
git commit -m "feat(prompts): healthCoach v3 — погода из профиля и guardrails внешних MCP"
```

---

### Task 5: Данные профиля и папка plans/

**Files:**
- Modify: `data/profile.md`
- Create: `plans/.gitkeep`

- [ ] **Step 1: Добавить город в профиль**

После строки `**Цель:** …` в `data/profile.md` вставить:
```markdown
**Город:** Челябинск, Россия  
```

- [ ] **Step 2: Создать plans/.gitkeep**

Пустой файл `plans/.gitkeep` (фабрика тоже создаёт папку на всякий случай, но коммит папки делает её видимой в репозитории).

- [ ] **Step 3: Commit**

```bash
git add data/profile.md plans/.gitkeep
git commit -m "feat(data): город в профиле для weather-демо, папка plans/ для filesystem"
```

---

### Task 6: Инспектор MCP на том же конфиге

**Files:**
- Modify: `scripts/mcp-inspect.ts`

- [ ] **Step 1: Переписать скрипт на общий конфиг**

Заменить содержимое целиком:

```ts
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
      console.log(`  📚 Ресурсы (${resources.resources.length}): ${resources.resources.map((r) => r.uri).join(', ')}`);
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
```

- [ ] **Step 2: Запустить инспектор**

Run: `npm run mcp:inspect`
Expected: markdown-health — OK со своими tools/resources; filesystem — OK (tools read/write/list…); weather — OK (geocoding, weather_forecast,…); notion — «⏭️ Пропущен (enabled: false, нужен NOTION_TOKEN в .env)» (если токена нет). Первый запуск npx может занять время на скачивание пакетов.

- [ ] **Step 3: Commit**

```bash
git add scripts/mcp-inspect.ts
git commit -m "feat(scripts): инспектор MCP читает общий конфиг серверов"
```

---

### Task 7: Удалить устаревший markdownClient.ts

**Files:**
- Delete: `src/mcp/markdownClient.ts`

- [ ] **Step 1: Удалить файл**

```bash
git rm src/mcp/markdownClient.ts
```

- [ ] **Step 2: Убедиться, что ссылок не осталось**

Run: `grep -rn "markdownClient" src app scripts || echo CLEAN`
Expected: `CLEAN`.

- [ ] **Step 3: Проверка компиляции и сборки**

Run: `npx tsc --noEmit && npm run build`
Expected: сборка успешна.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore(mcp): удалить markdownClient — подключение только через общий конфиг"
```

---

### Task 8: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Добавить раздел «Внешние MCP-серверы»**

Вставить после раздела про MCP/markdown-health (или сразу после «API», следуя структуре файла):

```markdown
## Внешние MCP-серверы: интеграция = конфиг

Все MCP-серверы агента описаны в одном месте — `src/mcp/servers.config.ts`.
Harness поднимает всё включённое и отдаёт tools агенту единым списком.
**Добавление нового сервера = новая запись в конфиге, ноль правок harness.**
Инспектор (`npm run mcp:inspect`) читает тот же конфиг и показывает статус и tools каждого сервера.

| Сервер | Пакет | Что даёт агенту | Авторизация |
|---|---|---|---|
| markdown-health | наш `src/mcp/markdownHealthServer.ts` | профиль, дневник, рецепты, сохранение плана | не требуется |
| filesystem | `@modelcontextprotocol/server-filesystem` (npx) | чтение/запись файлов — только в `data/` и `plans/` | не требуется |
| weather | [`open-meteo-mcp-server`](https://www.npmjs.com/package/open-meteo-mcp-server) (npx) | геокинг города → координаты и прогноз до 16 дней (Open-Meteo, все tools read-only) | не нужен (Open-Meteo free) |
| notion | `@notionhq/notion-mcp-server` (npx) | создание страниц в Notion | `NOTION_TOKEN` в `.env` (internal integration); выключен по умолчанию, поднимается сам при наличии токена |

Weather-пакет выбран после проверки запуском: `open-meteo-mcp-server` стартует через
`npx -y` по stdio без ключей и отдаёт tools `geocoding` и `weather_forecast`.

### Guardrails: «промпт — просьба, конфиг — стена»

Ограничения сначала ставятся там, где их нельзя обойти, и лишь потом повторяются в промпте:

| Сервер | Стена (конфиг/процесс) | Просьба (промпт коуча v3) |
|---|---|---|
| filesystem | allowed directories = `data/` и `plans/`, заданы аргументами запуска процесса | работать только с этими папками, перед записью звать `list_allowed_directories` |
| notion | права integration: ей выдана только страница «Wellness»; токен в `.env` | писать только туда |
| weather | read-only по природе API — ограничений не требует (не все серверы одинаково опасны) | погода — контекст, не медицинские выводы |

OAuth-серверы не подключаем осознанно: максимум токен из `.env` (notion).

### Демо-сценарии

1. **Погода** — задача: «спланируй тренировку на завтра с учётом погоды».
   Агент берёт город из `data/profile.md`, вызывает `[weather] geocoding` и
   `[weather] weather_forecast`; при плохой погоде переносит тренировку в зал.
2. **Filesystem** — задача: «сохрани мой план ещё и в отдельный файл plans/<дата>.md».
   Агент пишет файл через `[filesystem] write_file` — только внутри `plans/`.
3. **Notion** (при `NOTION_TOKEN`) — задача: «сохрани план страницей в мой Notion».
   Агент создаёт страницу на «Wellness» через `[notion] API-post-search` +
   `API-create-a-page`. Без токена сервер молча не поднимается и ничего не ломает.

Источники tools видны в UI («Что сделал агент») и в трейсах `runs/`: каждый вызов
помечен префиксом — `[weather]`, `[filesystem]`, `[notion]`, `[markdown-health]`, `[local]`.

### Что подключить ещё (не подключено)

- **Google Calendar** (`@gongrzhe/server-calendar-mcp`) — требует OAuth-flow, поэтому вынесен за скобки.
- **Database** (`@modelcontextprotocol/server-postgres` / `server-sqlite`) — SQL-запросы к БД.
- **Web Search** (Brave/Tavily MCP) — поиск в интернете.
```

- [ ] **Step 2: Обновить дерево структуры в README/AGENTS.md (опционально)**

Если в README есть список файлов структуры — дополнить строкой `src/mcp/servers.config.ts # конфиг всех MCP-серверов: добавление сервера = запись здесь`.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: внешние MCP-серверы, guardrails, демо-сценарии"
```

---

### Task 9: Сквозная верификация

- [ ] **Step 1: Сборка**

Run: `npm run build`
Expected: успешно.

- [ ] **Step 2: Инспектор**

Run: `npm run mcp:inspect`
Expected: markdown-health/filesystem/weather — OK; notion — пропущен (без токена).

- [ ] **Step 3: Демо погоды (нужны LLM-ключи)**

Запустить dev-сервер, отправить задачу «спланируй тренировку на завтра с учётом погоды».
Expected: в консоли/трейсе `runs/` видны `[weather] geocoding`, `[weather] weather_forecast`;
план ссылается на прогноз; в UI бейджи с префиксами источников.

- [ ] **Step 4: Демо filesystem**

Задача: «сохрани мой план ещё и в отдельный файл plans/<дата>.md».
Expected: файл появился в `plans/`, в toolCalls — `[filesystem] …`.

- [ ] **Step 5: Отключение сервера**

В `servers.config.ts` временно поставить `weather: enabled: false`, повторить любой запуск.
Expected: tools weather исчезают у агента, запуск проходит без ошибок. Вернуть `true`.

- [ ] **Step 6: Notion (если есть NOTION_TOKEN)**

Задача: «сохрани план страницей в мой Notion».
Expected: страница появляется в «Wellness»; без токена — сервер пропущен, ошибок нет.

- [ ] **Step 7: Финальный коммит мелких правок (если накопились)**

```bash
git status --short
git add -A
git commit -m "chore: правки по итогам сквозной проверки"
```
