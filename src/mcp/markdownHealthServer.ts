// MCP-сервер поверх markdown-файлов data/ (транспорт stdio).
//
// Отдельный процесс: его stdout занят JSON-RPC, поэтому ВСЕ логи — только в stderr.
// Бизнес-логика чтения/записи переиспользуется из src/skills/* (чистые функции);
// продуктовые правила harness (score, валидация ревью, решение о сохранении плана)
// сюда НЕ переносятся — сервер просто открывает доступ к данным по стандарту MCP.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { getProfile } from '../skills/profile';
import { getRecentLog, appendDailyLog } from '../skills/logs';
import { savePlan } from '../skills/plans';
import { listFavoriteRecipes } from '../skills/recipes';
import { readLastApprovedPlan } from '../skills/lastPlan';

const MIME_MARKDOWN = 'text/markdown';

// Фабрика сервера: модуль остаётся импортируемым (тесты могут гонять его через
// InMemoryTransport без спавна процесса). Сам процесс запускается только при
// прямом вызове файла — см. guard «запущен как скрипт» внизу.
export function createMarkdownHealthServer(): McpServer {
  const server = new McpServer({
    name: 'markdown-health',
    version: '1.0.0',
  });

  // ── Tools ───────────────────────────────────────────────────────────────
  // Описания — часть интерфейса модели: объясняем, КОГДА вызывать инструмент.
  server.registerTool(
    'read_profile',
    {
      title: 'Профиль пользователя',
      description:
        'Возвращает профиль пользователя: цель (например, набор мышечной массы), ограничения ' +
        '(непереносимость лактозы, старая травма плеча и т.п.), предпочтения в еде и тренировках, ' +
        'текущий режим. Вызови ПЕРЕД составлением плана, чтобы учесть индивидуальные особенности.',
      inputSchema: {},
    },
    async () => ({ content: [{ type: 'text' as const, text: getProfile() }] })
  );

  server.registerTool(
    'read_recent_logs',
    {
      title: 'Дневник за последние дни',
      description:
        'Возвращает записи дневника (сон, тренировки, питание, самочувствие) за последние days дней. ' +
        'Вызови, когда план должен учитывать недавние данные.',
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(30)
          .optional()
          .describe('Сколько последних дней дневника вернуть (по умолчанию 7).'),
      },
    },
    async ({ days }) => ({ content: [{ type: 'text' as const, text: getRecentLog(days ?? 7) }] })
  );

  server.registerTool(
    'append_daily_log',
    {
      title: 'Добавить запись в дневник',
      description:
        'Дописывает запись за сегодня в дневник (сон, еда, тренировки, самочувствие). ' +
        'Вызови, когда пользователь сообщает новые наблюдения, которые стоит сохранить.',
      inputSchema: {
        entry: z.string().min(1).describe('Текст записи за сегодня.'),
      },
    },
    async ({ entry }) => {
      appendDailyLog(entry);
      return { content: [{ type: 'text' as const, text: 'Запись добавлена в дневник.' }] };
    }
  );

  server.registerTool(
    'save_health_plan',
    {
      title: 'Сохранить wellness-план',
      description:
        'Сохраняет markdown wellness-плана в хранилище (data/output.md). ' +
        'Вызывается ТОЛЬКО harness-оркестратором после одобрения Safety Reviewer.',
      inputSchema: {
        markdown: z.string().min(1).describe('Полный текст плана в markdown.'),
      },
    },
    async ({ markdown }) => {
      savePlan(markdown);
      return { content: [{ type: 'text' as const, text: 'План сохранён.' }] };
    }
  );

  server.registerTool(
    'list_recipes',
    {
      title: 'Любимые рецепты',
      description:
        'Возвращает список любимых рецептов пользователя (завтраки, обеды, ужины, перекусы). ' +
        'Вызови, когда план питания или список покупок строится на любимых блюдах.',
      inputSchema: {},
    },
    async () => ({ content: [{ type: 'text' as const, text: listFavoriteRecipes() }] })
  );

  // ── Resources ───────────────────────────────────────────────────────────
  // Статические ресурсы: те же данные, но как читаемый контекст, а не tool-call.
  const resource = (uri: string, name: string, text: () => string) =>
    server.resource(name, uri, () => ({
      contents: [{ uri, mimeType: MIME_MARKDOWN, name, text: text() }],
    }));

  resource('profile://me', 'profile.md', getProfile);
  resource('logs://recent', 'log-recent.md', () => getRecentLog(7));
  resource('recipes://all', 'recipes.md', listFavoriteRecipes);
  resource('plans://latest', 'output.md', () => readLastApprovedPlan() ?? '');

  return server;
}

async function main(): Promise<void> {
  const server = createMarkdownHealthServer();
  await server.connect(new StdioServerTransport());
  console.error('[markdown-health] MCP-сервер запущен (stdio)');
}

// Guard «запущен как скрипт»: main() выполняется только при прямом вызове файла
// (node --import tsx src/mcp/markdownHealthServer.ts), а не при импорте модуля.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(
      '[markdown-health] Ошибка запуска MCP-сервера:',
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
  });
}
