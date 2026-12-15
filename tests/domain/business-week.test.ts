import { describe, expect, it } from 'vitest';
import { formatBusinessWeek, productWeekLine, weekNews } from '@/lib/domain/business-week';
import { appOwner, summarize, type MetricDay, type MetricName, type MetricSource } from '@/lib/domain/metrics';
import { NOW } from '../helpers/factories';

// NOW is 2026-11-25: the week is 18–24 November, the one before 11–17.
const TENRA = '6761530361';
const DALADA = '6817603558';
const owner = appOwner(
  [
    { id: 'p-tenra', name: 'Tenra', storeUrl: 'https://apps.apple.com/app/id6761530361' },
    { id: 'p-dalada', name: 'Dalada', storeUrl: 'https://apps.apple.com/app/id6817603558' },
  ],
  {},
);
const SOURCE: Partial<Record<MetricName, MetricSource>> = { installs: 'appstore_sales', ad_spend: 'apple_ads', revenue_net: 'revenuecat', paid_new: 'revenuecat' };
function each(app: string, metric: MetricName, from: number, to: number, value: number): MetricDay[] {
  const out: MetricDay[] = [];
  for (let n = from; n <= to; n++) {
    out.push({ app, source: SOURCE[metric]!, metric, day: `2026-11-${String(n).padStart(2, '0')}`, value, unit: metric === 'ad_spend' || metric === 'revenue_net' ? 'USD' : 'count' });
  }
  return out;
}
const rows = [
  ...each(TENRA, 'installs', 11, 17, 10),
  ...each(TENRA, 'installs', 18, 24, 5),
  ...each(TENRA, 'revenue_net', 11, 24, 3),
  ...each(TENRA, 'ad_spend', 18, 24, 4),
  ...each(DALADA, 'installs', 11, 17, 2),
  ...each(DALADA, 'installs', 18, 24, 3),
];
const products = summarize(rows, owner, 7, NOW);
const span = { from: '2026-11-18', to: '2026-11-25' };

describe('formatBusinessWeek', () => {
  it('gives totals, the biggest moves and a line per product', () => {
    const text = formatBusinessWeek(products, span, 'https://w.example')!;
    expect(text).toContain('<b>Бизнес за неделю 18–25 нояб.</b>');
    expect(text).toContain('Всего: выручка $21 (0 %), реклама $28 (новое), 56 установок (−33 %)\n');
    expect(text).toContain('• Tenra: установки (−50 %)');
    expect(text).toContain('• Dalada: установки (+50 %)');
    expect(text).toContain('• <b>Tenra</b>: 35 установок (−50 %), выручка $21 (0 %), реклама $28 (новое), итог −$7\n');
    expect(text.endsWith('<a href="https://w.example/business">Открыть «Бизнес»</a>')).toBe(true);
  });

  it('adds Claude’s tips by product, and is null without numbers', () => {
    const text = formatBusinessWeek(products, span, 'https://w.example', [{ product: 'Tenra', tips: ['Поднять цену <теста>'] }])!;
    expect(text).toContain('<b>Советы Claude: Tenra</b>\n• Поднять цену &lt;теста&gt;');
    expect(formatBusinessWeek([], span, 'https://w.example')).toBeNull();
  });

  it('stays within Telegram’s limit', () => {
    const tips = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(150)} ${i}`);
    const text = formatBusinessWeek(products, span, 'https://w.example', [{ product: 'Tenra', tips }])!;
    expect(text.length).toBeLessThanOrEqual(3800);
  });
});

describe('productWeekLine', () => {
  it('adds retention when PostHog has cohorts old enough', () => {
    const p = { ...products[0]!, retention: { d1: { value: 0.4, previous: null, change: null }, d7: { value: 0.15, previous: null, change: null }, d30: { value: null, previous: null, change: null } } };
    expect(productWeekLine(p)).toContain('удержание D1 40 % / D7 15 %');
  });
});

describe('weekNews', () => {
  it('skips small changes and small bases', () => {
    const calm = summarize([...each(TENRA, 'installs', 11, 17, 10), ...each(TENRA, 'installs', 18, 24, 11)], owner, 7, NOW);
    expect(weekNews(calm)).toEqual([]);
  });
});
