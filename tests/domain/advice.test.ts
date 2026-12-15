import { describe, expect, it } from 'vitest';
import { ADVICE, adviceProducts, advicePrompt, adviceReviews, adviceSpan, cleanAdvice, currentAdvice, isAdviceDue, productFacts } from '@/lib/domain/advice';
import { appOwner, summarize, type MetricDay, type MetricName, type MetricSource } from '@/lib/domain/metrics';
import { NOW } from '../helpers/factories';

const TENRA = '6761530361';
const owner = appOwner(
  [
    { id: 'p-tenra', name: 'Tenra', storeUrl: 'https://apps.apple.com/app/id6761530361' },
    { id: 'p-dalada', name: 'Dalada', storeUrl: 'https://apps.apple.com/app/id6817603558' },
  ],
  {},
);
const SOURCE: Partial<Record<MetricName, MetricSource>> = { installs: 'appstore_sales', ad_spend: 'apple_ads', revenue_net: 'revenuecat' };
function each(metric: MetricName, from: number, to: number, value: number): MetricDay[] {
  const out: MetricDay[] = [];
  for (let n = from; n <= to; n++) {
    out.push({ app: TENRA, source: SOURCE[metric]!, metric, day: `2026-11-${String(n).padStart(2, '0')}`, value, unit: metric === 'installs' ? 'count' : 'USD' });
  }
  return out;
}
const products = summarize([...each('installs', 11, 17, 10), ...each('installs', 18, 24, 5), ...each('ad_spend', 18, 24, 4)], owner, 7, NOW);
const tenra = products.find((p) => p.name === 'Tenra')!;

describe('productFacts', () => {
  it('lists only the numbers the product has, with the change', () => {
    const facts = productFacts(tenra);
    expect(facts).toContain('Установки из App Store: 35 (-50% к прошлой неделе)');
    expect(facts).toContain('Траты на рекламу: $28 (новое)');
    expect(facts.some((f) => f.startsWith('Выручка:'))).toBe(false);
  });
});

describe('advicePrompt', () => {
  it('gives each product with numbers its section and its reviews, capped', () => {
    const reviews = Array.from({ length: 12 }, (_, i) => ({ product: 'Tenra', rating: 2, title: null, body: `Отзыв ${i}` }));
    const text = advicePrompt(adviceProducts(products), reviews, { from: '2026-11-18', to: '2026-11-24' });
    expect(text).toContain('## Tenra');
    expect(text).not.toContain('## Dalada');
    expect(text).toContain('- 2★ Отзыв 0');
    expect(text).not.toContain(`Отзыв ${ADVICE.reviewsPerProduct}`);
  });
});

describe('cleanAdvice', () => {
  it('keeps known products, trims tips and drops empty ones', () => {
    const long = 'а'.repeat(ADVICE.tipChars + 50);
    const out = cleanAdvice(
      {
        products: [
          { product: 'Tenra', tips: [' Поднять ставку ', '', long, 'a', 'b', 'c', 'd'] },
          { product: 'Чужое', tips: ['x'] },
          { product: 'Tenra', tips: ['повтор'] },
          { product: 'Dalada', tips: [] },
        ],
      },
      ['Tenra', 'Dalada'],
    );
    expect(out).toHaveLength(1);
    expect(out![0]!.tips[0]).toBe('Поднять ставку');
    expect(out![0]!.tips[1]).toHaveLength(ADVICE.tipChars);
    expect(out![0]!.tips).toHaveLength(ADVICE.maxTips);
  });

  it('is null when nothing is left', () => {
    expect(cleanAdvice({ products: [{ product: 'X', tips: ['y'] }] }, ['Tenra'])).toBeNull();
    expect(cleanAdvice(null, ['Tenra'])).toBeNull();
  });
});

describe('isAdviceDue', () => {
  // 2026-11-27 is a Friday; 03:01 UTC is 08:01 in Almaty.
  const fri = new Date('2026-11-27T03:01:00Z');
  const span = adviceSpan(fri);
  it('is due on Friday without this week\'s tips, not on other days', () => {
    expect(span).toEqual({ from: '2026-11-20', to: '2026-11-26' });
    expect(isAdviceDue(fri, 'Asia/Almaty', null)).toBe(true);
    expect(isAdviceDue(new Date('2026-11-26T03:01:00Z'), 'Asia/Almaty', null)).toBe(false);
    expect(isAdviceDue(fri, 'Asia/Almaty', { at: fri, from: '2026-11-13', to: '2026-11-19', products: [{ product: 'Tenra', tips: ['x'] }] })).toBe(true);
  });
  it('waits an hour after a try that did not come back, and never after tips arrived', () => {
    const trying = { at: fri, ...span, products: [] };
    expect(isAdviceDue(new Date(fri.getTime() + 30 * 60_000), 'Asia/Almaty', trying)).toBe(false);
    expect(isAdviceDue(new Date(fri.getTime() + 61 * 60_000), 'Asia/Almaty', trying)).toBe(true);
    const done = { ...trying, products: [{ product: 'Tenra', tips: ['x'] }] };
    expect(isAdviceDue(new Date(fri.getTime() + 61 * 60_000), 'Asia/Almaty', done)).toBe(false);
    expect(currentAdvice(new Date('2026-11-27T13:01:00Z'), done)).toEqual(done.products);
    expect(currentAdvice(new Date('2026-12-04T13:01:00Z'), done)).toEqual([]);
  });
});

describe('adviceReviews', () => {
  it('names the product of each review and drops the rest', () => {
    const out = adviceReviews(
      [
        { projectId: 'p-tenra', rating: 5, title: 'Супер', body: 'b' },
        { projectId: null, rating: 1, title: null, body: 'x' },
      ],
      products,
    );
    expect(out).toEqual([{ product: 'Tenra', rating: 5, title: 'Супер', body: 'b' }]);
  });
});
