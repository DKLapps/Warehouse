/**
 * Claude's weekly tips on promotion: what to do next with each product, from its numbers and its
 * App Store reviews. Pure: the prompt and the check of the answer. The call is
 * `lib/advice/claude.ts`; the tick asks on Friday with the weekly report and keeps the answer in
 * `settings.promo_advice`, which «Бизнес» shows and Telegram sends with «Бизнес за неделю».
 */
import { adResult, formatMoney, type KPI, type Money, type ProductMetrics } from './metrics';

export interface ProductAdvice {
  product: string;
  tips: string[];
}

export interface PromoAdvice {
  /** When Claude wrote it. */
  at: Date;
  /** The week it is about, ISO days. */
  from: string;
  to: string;
  products: ProductAdvice[];
}

/** A review as the prompt needs it: the product, stars, its words. */
export interface AdviceReview {
  product: string;
  rating: number;
  title: string | null;
  body: string;
}

export const ADVICE = {
  minTips: 3,
  maxTips: 5,
  tipChars: 300,
  reviewsPerProduct: 10,
  reviewChars: 500,
} as const;

const pct = (k: KPI<number | Money>) =>
  typeof k.change === 'number' ? ` (${k.change >= 0 ? '+' : ''}${Math.round(k.change * 100)}% к прошлой неделе)` : k.change === 'new' ? ' (новое)' : '';
const share = (v: number | null) => (v === null ? null : `${Math.round(v * 100)}%`);

/** The numbers of one product as plain lines; only what the product has. */
export function productFacts(p: ProductMetrics): string[] {
  const out: string[] = [];
  const n = (label: string, k: KPI<number>) => k.value !== null && out.push(`${label}: ${k.value}${pct(k)}`);
  const m = (label: string, k: KPI<Money>) => k.value !== null && out.push(`${label}: ${formatMoney(k.value)}${pct(k)}`);
  n('Установки из App Store', p.installs);
  n('Показы рекламы Apple Ads', p.adImpressions);
  n('Нажатия на рекламу', p.adTaps);
  n('Установки из рекламы', p.adInstalls);
  m('Траты на рекламу', p.adSpend);
  n('Новые пробные подписки', p.trials);
  n('Новые платные подписки', p.paid);
  m('Выручка', p.revenue);
  m('MRR', p.mrr);
  const result = adResult(p);
  if (result) out.push(`Выручка минус реклама: ${formatMoney(result)}`);
  if (p.costPerInstall) out.push(`Цена установки из рекламы: ${formatMoney(p.costPerInstall)}`);
  if (p.costPerTrial) out.push(`Цена пробной подписки: ${formatMoney(p.costPerTrial)}`);
  const rates: [string, number | null][] = [
    ['CTR рекламы', p.tapRate],
    ['Нажатие → установка', p.tapToInstall],
    ['Установка → пробная', p.installToTrial],
    ['Пробная → платная', p.trialToPaid],
    ['Новые → прошли онбординг', p.onboardRate],
    ['Новые → увидели paywall', p.paywallRate],
    ['Вернулись на 1-й день', p.retention.d1.value],
    ['Вернулись на 7-й день', p.retention.d7.value],
    ['Вернулись на 30-й день', p.retention.d30.value],
  ];
  for (const [label, v] of rates) if (share(v)) out.push(`${label}: ${share(v)}`);
  n('Активных в день (в среднем)', p.appActive);
  n('Ошибок в приложении', p.appErrors);
  return out;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The request: the week's numbers and reviews per product, and what to answer. */
export function advicePrompt(products: ProductMetrics[], reviews: AdviceReview[], span: { from: string; to: string }): string {
  const parts: string[] = [
    `Неделя ${span.from} – ${span.to}. Ниже цифры iOS-приложений одного независимого разработчика ` +
      `за 7 дней (в скобках изменение к прошлым 7 дням) и последние отзывы App Store.`,
  ];
  for (const p of products) {
    const facts = productFacts(p);
    if (facts.length === 0) continue;
    parts.push('', `## ${p.name}`, ...facts.map((f) => `- ${f}`));
    const own = reviews.filter((r) => r.product === p.name).slice(0, ADVICE.reviewsPerProduct);
    if (own.length > 0) {
      parts.push('Отзывы:');
      for (const r of own) parts.push(`- ${r.rating}★ ${cut([r.title, r.body].filter(Boolean).join('. '), ADVICE.reviewChars)}`);
    }
  }
  parts.push(
    '',
    `Для каждого приложения выше дай от ${ADVICE.minTips} до ${ADVICE.maxTips} конкретных советов по продвижению ` +
      'на следующую неделю: реклама Apple Ads, страница в App Store, онбординг и paywall, удержание, отзывы. ' +
      'Каждый совет опирается на цифру или отзыв выше и называет её; одно-два предложения, по-русски, без вступлений. ' +
      'Если данных мало, скажи, что измерить. Название приложения пиши в точности как в заголовке.',
  );
  return parts.join('\n');
}

/** The answer as kept: known products only, tips trimmed, empty ones dropped; null if nothing is left. */
export function cleanAdvice(raw: { products?: { product?: unknown; tips?: unknown }[] } | null | undefined, known: string[]): ProductAdvice[] | null {
  const names = new Set(known);
  const out: ProductAdvice[] = [];
  for (const p of raw?.products ?? []) {
    if (typeof p.product !== 'string' || !names.has(p.product) || !Array.isArray(p.tips)) continue;
    const tips = p.tips
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => cut(t.trim(), ADVICE.tipChars))
      .slice(0, ADVICE.maxTips);
    if (tips.length > 0 && !out.some((o) => o.product === p.product)) out.push({ product: p.product, tips });
  }
  return out.length > 0 ? out : null;
}

/** Products that have any number to talk about. */
export const adviceProducts = (products: ProductMetrics[]) => products.filter((p) => productFacts(p).length > 0);

/** Reviews as the prompt takes them: those of a product with numbers, newest first as given. */
export function adviceReviews(
  reviews: { projectId: string | null; rating: number; title: string | null; body: string }[],
  products: ProductMetrics[],
): AdviceReview[] {
  const byProject = new Map(products.filter((p) => p.projectId).map((p) => [p.projectId!, p.name]));
  const out: AdviceReview[] = [];
  for (const r of reviews) {
    const product = r.projectId ? byProject.get(r.projectId) : undefined;
    if (product) out.push({ product, rating: r.rating, title: r.title, body: r.body });
  }
  return out;
}

const DAY = 86_400_000;
/** A try that has not come back in this time is over (the function was cut off): another may start. */
export const ADVICE_RETRY_MS = 60 * 60_000;

/** The seven days the tips are about: the week up to yesterday, as the products are counted. */
export function adviceSpan(now: Date): { from: string; to: string } {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: day(now.getTime() - 7 * DAY), to: day(now.getTime() - DAY) };
}

/**
 * On Friday in the owner's time zone, once: due while this week's tips are missing. A try in
 * progress is kept as tips with no products; it blocks another for an hour.
 */
export function isAdviceDue(now: Date, timezone: string, last: PromoAdvice | null): boolean {
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' }).format(now);
  if (weekday !== 'Fri') return false;
  if (!last || last.to !== adviceSpan(now).to) return true;
  return last.products.length === 0 && now.getTime() - last.at.getTime() >= ADVICE_RETRY_MS;
}

/** The tips of this week, for the Friday message; none when they are older or empty. */
export function currentAdvice(now: Date, last: PromoAdvice | null): ProductAdvice[] {
  return last && last.to === adviceSpan(now).to ? last.products : [];
}
