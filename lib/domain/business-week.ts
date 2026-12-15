/**
 * «Бизнес за неделю»: the products' main numbers over seven days against the seven before, and
 * what moved the most. Telegram gets it on Friday evening right after the weekly report. Pure.
 */
import { plural } from '@/components/format';
import { adResult, formatMoney, type KPI, type Money, type ProductMetrics } from './metrics';
import { weekSpan } from './week';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MAX_CHARS = 3800;
/** A change is news from this share, and only from a base that says something. */
const NEWS_SHARE = 0.2;
const NEWS_MIN_COUNT = 10;
const NEWS_MIN_MONEY = 10;
const NEWS_LIMIT = 5;

function pct(change: number | 'new' | null): string {
  if (change === null) return '';
  if (change === 'new') return ' (новое)';
  const p = Math.round(change * 100);
  return ` (${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p)} %)`;
}

/** Nothing either week says nothing: such a number is left out. */
const count = (k: KPI<number>, forms: [string, string, string]) =>
  k.value === null || (k.value === 0 && !k.previous) ? null : plural(k.value, forms) + pct(k.change);
const signed = (m: Money) => (m.amount < 0 ? `−${formatMoney({ ...m, amount: -m.amount })}` : formatMoney(m));
const money = (label: string, k: KPI<Money>) =>
  k.value === null || (k.value.amount === 0 && !k.previous?.amount) ? null : `${label} ${signed(k.value)}${pct(k.change)}`;

/** Sums of one currency; null when the products count in several. */
function sumMoney(values: (Money | null)[]): Money | null {
  const set = values.filter((v): v is Money => v !== null);
  if (set.length === 0) return null;
  const currency = set[0]!.currency;
  if (set.some((v) => v.currency !== currency)) return null;
  return { amount: Math.round(set.reduce((a, v) => a + v.amount, 0) * 100) / 100, currency };
}

function totalKpi(products: ProductMetrics[], pick: (p: ProductMetrics) => KPI<Money>): KPI<Money> {
  const value = sumMoney(products.map((p) => pick(p).value));
  const previous = sumMoney(products.map((p) => pick(p).previous));
  const change = value && previous ? (previous.amount === 0 ? (value.amount === 0 ? null : 'new') : value.amount / previous.amount - 1) : null;
  return { value, previous, change };
}

function countKpi(products: ProductMetrics[], pick: (p: ProductMetrics) => KPI<number>): KPI<number> {
  const has = products.filter((p) => pick(p).value !== null);
  if (has.length === 0) return { value: null, previous: null, change: null };
  const value = has.reduce((a, p) => a + (pick(p).value ?? 0), 0);
  const previous = has.reduce((a, p) => a + (pick(p).previous ?? 0), 0);
  return { value, previous, change: previous === 0 ? (value === 0 ? null : 'new') : value / previous - 1 };
}

/** The biggest moves of the week, as «Tenra: установки −45 %». */
export function weekNews(products: ProductMetrics[]): string[] {
  const moves: { text: string; size: number }[] = [];
  const add = (p: ProductMetrics, label: string, k: KPI<number | Money>, base: number | null, min: number) => {
    if (typeof k.change !== 'number' || Math.abs(k.change) < NEWS_SHARE || (base ?? 0) < min) return;
    moves.push({ text: `${p.name}: ${label}${pct(k.change)}`, size: Math.abs(k.change) });
  };
  for (const p of products) {
    add(p, 'установки', p.installs, p.installs.previous, NEWS_MIN_COUNT);
    add(p, 'пробные', p.trials, p.trials.previous, NEWS_MIN_COUNT);
    add(p, 'выручка', p.revenue, p.revenue.previous?.amount ?? null, NEWS_MIN_MONEY);
    add(p, 'реклама', p.adSpend, p.adSpend.previous?.amount ?? null, NEWS_MIN_MONEY);
    add(p, 'активные в день', p.appActive, p.appActive.previous, NEWS_MIN_COUNT);
  }
  return moves.sort((a, b) => b.size - a.size).slice(0, NEWS_LIMIT).map((m) => m.text);
}

/** A line per product with what it has: installs, trials, paid, revenue, ads and their result, MRR. */
export function productWeekLine(p: ProductMetrics): string | null {
  const parts = [
    count(p.installs, ['установка', 'установки', 'установок']),
    count(p.trials, ['пробный', 'пробных', 'пробных']),
    count(p.paid, ['оплата', 'оплаты', 'оплат']),
    money('выручка', p.revenue),
    money('реклама', p.adSpend),
  ].filter((x): x is string => x !== null);
  const result = adResult(p);
  if (result) parts.push(`итог ${signed(result)}`);
  if (p.mrr.value && p.mrr.value.amount > 0) parts.push(`MRR ${formatMoney(p.mrr.value)}`);
  const kept = (['d1', 'd7', 'd30'] as const)
    .filter((n) => p.retention?.[n].value != null)
    .map((n) => `${n.toUpperCase()} ${Math.round((p.retention[n].value as number) * 100)} %`);
  if (kept.length > 0) parts.push(`удержание ${kept.join(' / ')}`);
  if (parts.length === 0) return null;
  return `<b>${esc(p.name)}</b>: ${esc(parts.join(', '))}`;
}

/** The whole message (HTML mode); null when no product has numbers. `advice` is Claude's, by product. */
export function formatBusinessWeek(
  products: ProductMetrics[],
  span: { from: string; to: string },
  baseUrl: string,
  advice: { product: string; tips: string[] }[] = [],
): string | null {
  const lines = products.map(productWeekLine).filter((l): l is string => l !== null);
  if (lines.length === 0) return null;
  const parts: string[] = [`<b>Бизнес за неделю ${weekSpan(span.from, span.to)}</b>`];

  const total = [
    money('выручка', totalKpi(products, (p) => p.revenue)),
    money('реклама', totalKpi(products, (p) => p.adSpend)),
    count(countKpi(products, (p) => p.installs), ['установка', 'установки', 'установок']),
    count(countKpi(products, (p) => p.paid), ['оплата', 'оплаты', 'оплат']),
  ].filter((x): x is string => x !== null);
  if (products.length > 1 && total.length > 0) parts.push(`Всего: ${esc(total.join(', '))}`);

  const news = weekNews(products);
  if (news.length > 0) parts.push('', '<b>Главные изменения</b>', ...news.map((n) => `• ${esc(n)}`));
  parts.push('', '<b>По продуктам</b>', ...lines.map((l) => `• ${l}`));
  for (const a of advice) {
    if (a.tips.length === 0) continue;
    parts.push('', `<b>Советы Claude: ${esc(a.product)}</b>`, ...a.tips.map((t) => `• ${esc(t)}`));
  }
  const footer = `\n<a href="${baseUrl}/business">Открыть «Бизнес»</a>`;
  // Whole lines go from the end until it fits: a cut through a tag would make Telegram refuse it.
  while (parts.length > 1 && parts.join('\n').length + footer.length + 2 > MAX_CHARS) parts.pop();
  return parts.join('\n') + footer;
}
