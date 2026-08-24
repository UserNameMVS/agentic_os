// Инструмент списка покупок: извлекает продукты из плана и пишет data/shopping.md.
// Одна ответственность — превратить план питания в перечень покупок.
// ВАЖНО: список строится по СЕКЦИЯМ ПИТАНИЯ (а не по всем строкам-спискам),
// чтобы в него не попали упражнения, советы по сну и триггеры обращения к врачу.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tool } from '@openai/agents';
import { z } from 'zod';

// Заголовки секций, из которых стоит извлекать продукты.
const FOOD_SECTION_PATTERN = /питани|рацион|меню|завтрак|перекус|обед|ужин|еда|ед|продукт|напитк/i;

// Строки, которые явно НЕ продукты, даже если стоят как "- " в плане.
const NON_FOOD_PATTERN =
  /(приседани|отжимани|планка|тяга|жим|разведени|скручивани|выпад|бег|скакалк|тренировк|кардио|растяжк|заминк|подход|повторени|минут|разминк|подъем|сустав|боль|усталост|сон|спать|трекер|дневник|ритуал|гаджет|вод|пить|стакан|литров)/i;

// Словарь продуктов: частые написания → каноническое название для магазина.
// qtyHint — особое правило количества для штучных продуктов (яйца), где число
// стоит ДО слова и у общего токена нет единицы ("2 вареных яйца", "3 яиц").
// generic — общая категория («ягоды», «овощи»): рядом с количеством в плане
// обычно перечислен конкретный состав ("черника или малина") — его тоже берём,
// чтобы в магазине было понятно, ЧТО именно покупать.
type ProductRule = {
  pattern: RegExp;
  item: string;
  qtyHint?: RegExp;
  generic?: boolean;
};

const PRODUCT_PATTERNS: ProductRule[] = [
  { pattern: /овсян|геркулес/i, item: 'овсянка' },
  { pattern: /яйц|омлет/i, item: 'яйца', qtyHint: /(\d+)\s*(?:шт\.?|штук\w*|варен(?:ых|ые|ом|ым|ый)?|яйц\w*|яиц\w*)/i },
  { pattern: /творог/i, item: 'творог' },
  { pattern: /йогурт/i, item: 'йогурт без сахара' },
  { pattern: /кефир/i, item: 'кефир' },
  { pattern: /молок/i, item: 'молочные продукты (безлактозные)' },
  { pattern: /сыр/i, item: 'сыр' },
  { pattern: /оливков/i, item: 'оливковое масло' },
  { pattern: /банан/i, item: 'бананы' },
  { pattern: /яблок/i, item: 'яблоки' },
  { pattern: /ягод/i, item: 'ягоды', generic: true },
  { pattern: /фрукт/i, item: 'фрукты', generic: true },
  { pattern: /овощ/i, item: 'овощи', generic: true },
  { pattern: /брокколи/i, item: 'брокколи' },
  { pattern: /фасол/i, item: 'стручковая фасоль' },
  { pattern: /салат|огур|помидор|зелень/i, item: 'овощи для салата', generic: true },
  { pattern: /греч/i, item: 'гречка' },
  { pattern: /\bрис\b/i, item: 'рис (бурый)' },
  { pattern: /киноа/i, item: 'киноа' },
  { pattern: /хлебц/i, item: 'хлебцы' },
  { pattern: /хлеб/i, item: 'хлеб (цельнозерновой)' },
  { pattern: /куриц/i, item: 'курица (грудка)' },
  { pattern: /индейк/i, item: 'индейка' },
  { pattern: /говядин/i, item: 'говядина (нежирная)' },
  { pattern: /лосос|тунец|треск|рыб/i, item: 'рыба (лосось/треска)' },
  { pattern: /орех/i, item: 'орехи', generic: true },
  { pattern: /миндал/i, item: 'миндаль' },
  { pattern: /авокадо/i, item: 'авокадо' },
  { pattern: /протеин/i, item: 'протеиновый порошок' },
  { pattern: /батончик/i, item: 'протеиновые батончики' },
  { pattern: /мёд|мед\b/i, item: 'мёд' },
  { pattern: /хумус/i, item: 'хумус' },
  { pattern: /лимон/i, item: 'лимоны' },
  { pattern: /картоф|батат/i, item: 'картофель или батат' },
];

// Токены количества: "50-60 г", "2.5-3 л", "1 ст.л.", "2 шт", "1 порция".
// ВНИМАНИЕ: без u-флага \b не видит кириллицу как букву, поэтому для «г»/«л»
// используем отрицательный просмотр вперёд, а не \b (иначе "50-60 г" не матчится).
const QTY_RE =
  /(\d+(?:[.,]\d+)?(?:\s*[–—-]\s*\d+(?:[.,]\d+)?)?)\s*(кг(?![а-яё])|грам\w*|гр\.?|г(?![а-яё])|ст\.?\s*л\.?|ч\.?\s*л\.?|миллилитр\w*|мл(?![а-яё])|литр\w*|л(?![а-яё])|штук\w*|шт\.?|порци[яий]?|банк\w*|пачк\w*|уп\w*)/gi;

type Qty = { min: number; max: number; unit: string };

function parseQty(text: string): Qty | null {
  const m = text.match(/^(\d+(?:[.,]\d+)?)(?:\s*[–—-]\s*(\d+(?:[.,]\d+)?))?\s*(.+)$/i);
  if (!m) return null;
  const toNum = (s: string) => parseFloat(s.replace(',', '.'));
  const min = toNum(m[1]);
  const max = m[2] ? toNum(m[2]) : min;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) return null;
  return { min, max, unit: m[3].trim().toLowerCase() };
}

// Ближайший к ключевому слову продукта токен количества в строке: чтобы "ягоды 100 г"
// не попадали в количество "овсянки" из той же строки. Возвращает и позицию токена
// (нужна для дедупликации, когда синонимы продукта указывают на один "150-200 г").
function nearestQtyInLine(
  line: string,
  keywordIdx: number
): { q: Qty; start: number } | null {
  const start = Math.max(0, keywordIdx - 60);
  const end = Math.min(line.length, keywordIdx + 120);
  const windowText = line.slice(start, end);
  let best: { q: Qty; start: number; dist: number } | null = null;
  for (const m of windowText.matchAll(QTY_RE)) {
    const absStart = start + (m.index ?? 0);
    const center = absStart + m[0].length / 2;
    const dist = Math.abs(center - keywordIdx);
    if (!best || dist < best.dist) {
      const q = parseQty(m[0]);
      if (q) best = { q, start: absStart, dist };
    }
  }
  return best ? { q: best.q, start: best.start } : null;
}

// Количество для штучной позиции (яйца): "2 вареных яйца" → 2 шт.
function hintQtyInLine(
  line: string,
  keywordIdx: number,
  hint: RegExp
): { q: Qty; start: number } | null {
  const start = Math.max(0, keywordIdx - 40);
  const end = Math.min(line.length, keywordIdx + 40);
  const m = line.slice(start, end).match(hint);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return { q: { min: n, max: n, unit: 'шт' }, start: start + (m.index ?? 0) };
}

// Форматирует одно количество: "50–60 г" или "150 г".
function formatQty(q: Qty): string {
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ','));
  const value = q.min === q.max ? fmt(q.min) : `${fmt(q.min)}–${fmt(q.max)}`;
  return `${value} ${q.unit}`;
}

// Контекст скобок для упоминания продукта.
// Случай 1 — скобка сразу за словом:  "ягодами (100 г, например, черника)"
// Случай 2 — слово стоит ВНУТРИ скобки: "салат из овощей (200 г: огурцы, зелень)"
// Лимит 8 симв. в случае 1 отсекает скобки соседних блюд
// ("молока ... , яблоко (среднее, ~150-200 г)" — не наша скобка).
function bracketContext(
  line: string,
  kwStart: number,
  kwLen: number
): string | null {
  const kwEnd = kwStart + kwLen;

  const open = line.indexOf('(', kwEnd);
  if (open !== -1 && open - kwEnd <= 8) {
    const close = line.indexOf(')', open);
    if (close !== -1) return line.slice(open + 1, close);
  }

  const openBefore = line.lastIndexOf('(', kwStart);
  const closeBefore = line.lastIndexOf(')', kwStart);
  if (openBefore !== -1 && (closeBefore === -1 || closeBefore < openBefore)) {
    const close = line.indexOf(')', kwEnd);
    if (close !== -1) return line.slice(openBefore + 1, close);
  }
  return null;
}

// Первое количество в тексте.
function firstQtyIn(text: string): Qty | null {
  const m = text.match(new RegExp(QTY_RE.source, 'i'));
  return m ? parseQty(m[0]) : null;
}

// Количество, ближайшее к ключевому слову внутри диапазона [from, to).
function nearestQtyInRange(
  line: string,
  from: number,
  to: number,
  keywordIdx: number
): Qty | null {
  let best: Qty | null = null;
  let bestDist = Infinity;
  const flags = QTY_RE.flags.includes('g') ? QTY_RE.flags : `${QTY_RE.flags}g`;
  for (const m of line.slice(from, to).matchAll(new RegExp(QTY_RE.source, flags))) {
    const center = from + (m.index ?? 0) + m[0].length / 2;
    const dist = Math.abs(center - keywordIdx);
    if (dist < bestDist) {
      const q = parseQty(m[0]);
      if (q) {
        best = q;
        bestDist = dist;
      }
    }
  }
  return best;
}

// Приоритет количества: спец-правило (штучные) → своя скобка → ближайший токен.
function resolveHit(
  line: string,
  kwStart: number,
  kwLen: number,
  rule: ProductRule
): { q: Qty } | null {
  const kwEnd = kwStart + kwLen;

  if (rule.qtyHint) {
    const hint = hintQtyInLine(line, kwStart, rule.qtyHint);
    if (hint) return hint;
  }

  // Скобка сразу за словом продукта
  const open = line.indexOf('(', kwEnd);
  if (open !== -1 && open - kwEnd <= 8) {
    const close = line.indexOf(')', open);
    if (close !== -1) {
      const q = firstQtyIn(line.slice(open + 1, close));
      if (q) return { q };
    }
  }

  // Слово внутри скобки → ближайший к нему токен в пределах этой скобки
  // (иначе «первый в скобке» может оказаться количеством другого блюда).
  const openBefore = line.lastIndexOf('(', kwStart);
  const closeBefore = line.lastIndexOf(')', kwStart);
  if (openBefore !== -1 && (closeBefore === -1 || closeBefore < openBefore)) {
    const close = line.indexOf(')', kwEnd);
    if (close !== -1) {
      const q = nearestQtyInRange(line, openBefore + 1, close, kwStart);
      if (q) return { q };
    }
  }

  return nearestQtyInLine(line, kwStart);
}

// Чистит текст уточнения: убирает количества и служебные слова, сохраняя запятые
// между продуктами. "100 г, например, замороженная черника или малина"
// → "замороженная черника или малина"; "200 г: огурцы, помидоры, зелень" без изменений.
function cleanClarify(inner: string): string | null {
  let s = inner.replace(new RegExp(QTY_RE.source, 'gi'), ' ');
  s = s.replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, '');
  s = s.replace(/^(?:например|напр\.?|такие\s+как|типа)[,:]?\s*/iu, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s || /\d/.test(s) || s.length < 2 || s.length > 60) return null;
  return s;
}

// Уточнение состава для общих категорий ("ягоды", "овощи"): что именно
// перечислено в плане рядом с количеством. Первое валидное уточнение.
function clarifyForItem(foodText: string, rule: ProductRule): string | undefined {
  const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
  const pattern = new RegExp(rule.pattern.source, flags);
  for (const line of foodText.split(/\r?\n/)) {
    for (const m of line.matchAll(pattern)) {
      const inner = bracketContext(line, m.index ?? 0, m[0].length);
      const clar = inner ? cleanClarify(inner) : null;
      if (clar) return clar;
    }
  }
  return undefined;
}

// Количество продукта — берём ПЕРВУЮ находку (ближайший токен к первому же
// упоминанию продукта). Это даёт «минимум» из диапазона и не суммирует чужие
// токены соседних продуктов («1 ст.л.» из салата не прилипает к "овощам").
function quantityForItem(foodText: string, rule: ProductRule): string | null {
  const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
  const pattern = new RegExp(rule.pattern.source, flags);
  for (const line of foodText.split(/\r?\n/)) {
    for (const m of line.matchAll(pattern)) {
      const hit = resolveHit(line, m.index ?? 0, m[0].length, rule);
      if (hit) return formatQty(hit.q);
    }
  }
  return null;
}

// Извлекает из плана только секции питания (по заголовкам) и возвращает их текст.
export function extractFoodSections(planMarkdown: string): string {
  const lines = planMarkdown.split(/\r?\n/);
  const sections: string[] = [];
  let inFoodSection = false;

  for (const line of lines) {
    const heading = line.match(/^\s*#{1,6}\s*(.+)$/) || line.match(/^\s*\*\*(.+?)\*\*\s*:?\s*$/);
    if (heading) {
      inFoodSection = FOOD_SECTION_PATTERN.test(heading[1]);
      continue;
    }
    if (inFoodSection) sections.push(line);
  }

  return sections.join('\n');
}

// Собирает продукты с количеством по словарю. Сумма количества — за день.
export function extractShoppingItems(planMarkdown: string): ShoppingItem[] {
  // Детектируем продукт по всему плану, но количество считаем ТОЛЬКО по секциям
  // питания — без дублирования строк (нельзя склеивать секции с полным текстом).
  const foodText = extractFoodSections(planMarkdown);
  const seen = new Set<string>();
  const items: ShoppingItem[] = [];
  for (const rule of PRODUCT_PATTERNS) {
    if (!rule.pattern.test(planMarkdown)) continue;
    const key = rule.item.toLocaleLowerCase('ru-RU');
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      item: rule.item,
      qty: quantityForItem(foodText, rule),
      clar: rule.generic ? clarifyForItem(foodText, rule) : undefined,
    });
  }
  return items;
}

// Фолбэк-парсер на случай, если в плане нет привычных секций питания:
// берёт строки "- ..." и отсеивает явно не продуктовые.
export function extractProducts(planMarkdown: string): ShoppingItem[] {
  const seen = new Set<string>();
  const items: ShoppingItem[] = [];
  for (const line of planMarkdown.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*+•]\s+(.+)$/);
    if (!m) continue;
    const text = m[1].trim().replace(/\*\*/g, '').trim();
    if (!text || /^[#*_\-–—]*$/.test(text)) continue;
    if (NON_FOOD_PATTERN.test(text)) continue;
    const key = text.toLocaleLowerCase('ru-RU');
    if (seen.has(key)) continue;
    seen.add(key);
    const qtyTokens = [...line.matchAll(QTY_RE)].map((tm) => tm[0]);
    items.push({ item: text, qty: qtyTokens.length ? qtyTokens.join(' + ') : null });
  }
  return items;
}

export type ShoppingItem = { item: string; qty: string | null; clar?: string };

// Пытается собрать список: словарь по секциям питания, иначе фолбэк по строкам.
function itemsFrom(planMarkdown: string): ShoppingItem[] {
  const dict = extractShoppingItems(planMarkdown);
  return dict.length > 0 ? dict : extractProducts(planMarkdown);
}

// Составляет список покупок с количеством, пишет его в data/shopping.md и возвращает markdown.
// Если в переданном тексте нет секций питания — берёт последний план из data/output.md.
export function generateShoppingList(planMarkdown: string, root = process.cwd()): string {
  let source = planMarkdown;
  if (extractFoodSections(planMarkdown).trim().length === 0) {
    try {
      const saved = readFileSync(join(root, 'data', 'output.md'), 'utf-8');
      if (saved.trim().length > 0) source = saved;
    } catch {
      // data/output.md нет — оставляем переданный текст.
    }
  }

  const items = itemsFrom(source);
  const list = [
    '# Список покупок',
    '',
    '> Количество «мин–макс» — из плана на день; минимум = нижняя граница.',
    '',
    ...(items.length
      ? items.map((p) => {
          const clar = p.clar ? ` (${p.clar})` : '';
          const qty = p.qty ? ` — ${p.qty}` : '';
          return `- ${p.item}${clar}${qty}`;
        })
      : ['(в плане не найдено продуктов питания для списка)']),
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

// Инструмент Health Coach: принимает текст плана и возвращает (и сохраняет) список покупок.
export const generateShoppingListTool = tool({
  name: 'generateShoppingList',
  description: [
    'Принимает текст плана питания (planMarkdown) и превращает его в список покупок',
    'с количеством (граммы/штуки/порции из плана), пишет результат в data/shopping.md',
    'и возвращает markdown списка. Если в planMarkdown нет секций питания — берёт',
    'последний план из data/output.md. Вызови, когда пользователь просит «список покупок»,',
    '«что купить», «покупки к плану», «список к последнему плану» (в этом случае сначала',
    'вызови readLastApprovedPlan).',
  ].join(' '),
  parameters: z.object({
    planMarkdown: z.string().describe('Полный markdown плана питания, для которого нужен список покупок.'),
  }),
  strict: true,
  execute: (input) => generateShoppingList((input as { planMarkdown: string }).planMarkdown),
});