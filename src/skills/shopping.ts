// Инструмент списка покупок.
// Разделение ответственности: Health Coach (LLM) ИЗВЛЕКАЕТ позиции из секций
// питания плана — он понимает синонимы и контекст лучше любого словаря паттернов;
// код только валидирует структуру (zod), дедуплицирует одинаковые продукты
// и записывает data/shopping.md.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Одна позиция списка: продукт + количество из плана + необязательное уточнение.
// qty/clar nullable вместо optional: strict JSON schema требует все поля в required.
export const ShoppingItemSchema = z.object({
  item: z
    .string()
    .min(1)
    .max(80)
    .describe('Конкретный продукт как для магазина: «огурцы», «куриная грудка» — не общая категория вроде «овощи».'),
  qty: z
    .string()
    .max(40)
    .nullable()
    .describe(
      'Количество из плана или реалистичная порция при разбивке группы: штучное — в штуках («2 шт»). «По вкусу» — только зелень и специи, основные ингредиенты всегда с количеством; иначе null.'
    ),
  clar: z
    .string()
    .max(60)
    .nullable()
    .describe('Уточнение по контексту («для салата») или варианты на выбор («руккола или петрушка»), либо null.'),
});

export type ShoppingItem = {
  item: string;
  qty?: string;
  clar?: string;
};

// Приводит позицию от модели к валидному виду. Модели без жёсткого strict-режима
// (groq, openrouter) шлют qty числом («qty": 100») или добавляют лишние поля —
// такие позиции чинятся, а не отбрасываются.
function coerceItem(raw: unknown): ShoppingItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const item = typeof r.item === 'string' ? r.item.trim() : '';
  if (!item) return null;
  const asText = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v.trim() || undefined;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return undefined;
  };
  const extra = typeof r.clar === 'string' ? r.clar.trim() || undefined : asText(r.clar);
  let qty = asText(r.qty);
  let clar = extra;
  // Модель иногда кладёт количество в уточнение («огурец» + clar «1 средний»):
  // если qty пуст, а в clar есть цифра — переносим количество на место.
  if (!qty && clar && /\d/.test(clar)) {
    qty = clar;
    clar = undefined;
  }
  return { item, qty, clar };
}

// Внутренняя проверка после приведения типов: qty/clar могут отсутствовать
// (null от модели → undefined). Схема тула выше остаётся nullable для strict.
const InternalItemSchema = z.object({
  item: z.string().min(1).max(80),
  qty: z.string().max(40).optional(),
  clar: z.string().max(60).optional(),
});

// Ключ дедупликации: нижний регистр, ё→е, только буквы и цифры — чтобы
// «Овощи для салата» и «овощи» считались одной позицией.
function normalizeKey(item: string): string {
  return item
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
}

// Убирает дубли позиций (первая выигрывает) и пустые названия.
export function dedupeItems(items: ShoppingItem[]): ShoppingItem[] {
  const seen = new Map<string, ShoppingItem>();
  for (const it of items) {
    const key = normalizeKey(it.item);
    if (!key || seen.has(key)) continue;
    seen.set(key, it);
  }
  return [...seen.values()];
}

// Форматирует одну позицию: "- овощи (огурцы, помидоры) — 200 г".
function formatLine(p: ShoppingItem): string {
  const clar = p.clar ? ` (${p.clar})` : '';
  const qty = p.qty ? ` — ${p.qty}` : '';
  return `- ${p.item}${clar}${qty}`;
}

// Валидирует позиции, собирает markdown, пишет data/shopping.md и возвращает его.
export function generateShoppingList(rawItems: unknown[], root = process.cwd()): string {
  // Сначала приводим типы (числа → строки и т.п.), затем строгая zod-проверка
  // контракта. Неисправимые позиции отбрасываются с логом — частично хороший
  // список лучше упавшего вызова инструмента.
  const dropped: number[] = [];
  const items = dedupeItems(
    rawItems
      .map((p, i) => ({ coerced: coerceItem(p), i }))
      .map(({ coerced, i }) => {
        if (!coerced) {
          dropped.push(i);
          return null;
        }
        const parsed = InternalItemSchema.safeParse(coerced);
        if (!parsed.success) {
          dropped.push(i);
          return null;
        }
        return parsed.data;
      })
      .filter((p): p is ShoppingItem => p !== null)
  );
  if (dropped.length > 0) {
    console.log(`🛒 generateShoppingList: отброшено невалидных позиций: ${dropped.length}`);
  }

  const list = [
    '# Список покупок',
    '',
    '> Количества — из плана питания на день.',
    '',
    ...(items.length ? items.map(formatLine) : ['(в плане не найдено продуктов питания для списка)']),
  ].join('\n');

  writeFileSync(join(root, 'data', 'shopping.md'), list, 'utf-8');
  return list;
}

// Читает сохранённый generateShoppingList список для показа в карточке результата.
export function readShoppingList(root = process.cwd()): string | null {
  try {
    return readFileSync(join(root, 'data', 'shopping.md'), 'utf-8');
  } catch {
    return null;
  }
}

// Инструмент Health Coach: модель сама извлекает позиции из плана (см. промпт),
// тул валидирует, дедуплицирует, сохраняет data/shopping.md и возвращает markdown.
// Фабрика с инъекцией root — вместо модульного синглтона на неявном process.cwd().
export function createGenerateShoppingListTool(root = process.cwd()) {
  return tool({
    name: 'generateShoppingList',
    description: [
      'Принимает готовый список позиций покупок (items), извлечённых тобой из секций',
      'питания плана: конкретные продукты (общие категории разбивай на составляющие,',
      'деля количество), количества из плана и уточнения по контексту. Проверяет данные,',
      'убирает дубли, пишет результат в data/shopping.md и возвращает markdown списка.',
      'Вызови, когда пользователь просит «список покупок», «что купить», «покупки к плану»,',
      '«список к последнему плану» (тогда сначала вызови readLastApprovedPlan и извлеки',
      'позиции из него).',
    ].join(' '),
    parameters: z.object({
      items: z.array(ShoppingItemSchema).describe('Позиции покупок, извлечённые из секций питания плана.'),
    }),
    strict: true,
    execute: (input) => {
      const { items } = input as { items: Array<{ item: string; qty: string | null; clar: string | null }> };
      const mapped = items.map((p) => ({
        item: p.item,
        qty: p.qty === null ? undefined : p.qty,
        clar: p.clar === null ? undefined : p.clar,
      }));
      // Страховка от ленивой модели: «по вкусу» у основных ингредиентов вместо
      // количества. Возвращаем ошибку как результат тула — агентный цикл даст
      // модели шанс исправить список и вызвать тул повторно.
      const TASTE_RE = /по\s+вкусу/i;
      const tasteCount = mapped.filter((p) => p.qty !== undefined && TASTE_RE.test(p.qty)).length;
      if (tasteCount > 2) {
        return (
          `Ошибка: у ${tasteCount} позиций количество «по вкусу». «По вкусу» можно ставить только зелени и специям; ` +
          'основные ингредиенты (овощи, фрукты, мясо) должны иметь конкретное количество — ' +
          'штучные в штуках («помидоры — 2 шт», «огурец — 1 шт»), остальное в граммах из плана. ' +
          'Повтори вызов с исправленным списком.'
        );
      }
      return generateShoppingList(mapped, root);
    },
  });
}

