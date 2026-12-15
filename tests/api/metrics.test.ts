import { beforeEach, describe, expect, it } from 'vitest';
import { handleMetrics, type MetricsDeps } from '@/lib/api/metrics';
import type { MetricDay } from '@/lib/domain/metrics';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

let store: PgStore;
let owner: boolean;
beforeEach(async () => {
  ({ store } = await testStore());
  owner = true;
});

const deps = (over: Partial<MetricsDeps> = {}): MetricsDeps => ({
  store,
  now: NOW,
  isOwner: async () => owner,
  configured: { revenuecat: true, appstore_sales: true, apple_ads: false, posthog: false },
  ...over,
});
const get = (days = '7') => new Request(`https://w.example/api/metrics?days=${days}`);
const row = (app: string, metric: MetricDay['metric'], source: MetricDay['source'], value: number, day = '2026-11-20'): MetricDay => ({
  app, source, metric, day, value, unit: metric === 'ad_spend' ? 'USD' : 'count',
});

describe('GET /api/metrics', () => {
  it('only to the owner', async () => {
    owner = false;
    expect((await handleMetrics(get(), deps())).status).toBe(401);
  });

  it('only for 7, 30 or 90 days', async () => {
    expect((await handleMetrics(get('28'), deps())).status).toBe(400);
    expect((await handleMetrics(new Request('https://w.example/api/metrics'), deps())).status).toBe(200);
  });

  it('the products with their numbers, the app no passport links to as «Без проекта», and a total', async () => {
    await store.ensureRepo('dkicekeeper/Tenra', 'main', 'Tenra');
    await store.replaceRepoDocs(
      'dkicekeeper/Tenra',
      [{ repo: 'dkicekeeper/Tenra', path: 'docs/project.md', kind: 'project', id: 'project', title: 'Tenra', status: 'live', fields: { links: { store: 'https://apps.apple.com/app/id6761530361' } }, body: '', blobSha: 'a' }],
      't1',
      NOW,
    );
    await store.upsertMetricDays([row('6761530361', 'installs', 'appstore_sales', 30), row('424242', 'installs', 'appstore_sales', 2)]);
    await store.touchSource('appstore_sales', NOW, true);
    const res = await handleMetrics(get('30'), deps());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      days: number;
      products: { name: string; installs: { value: number } }[];
      total: { installs: { value: number } };
      sources: { source: string; configured: boolean; lastOkAt: string | null; dataUntil: string | null }[];
    };
    expect(body.days).toBe(30);
    expect((body as unknown as { trialCostLimit: number }).trialCostLimit).toBe(15);
    expect(body.products.map((p) => [p.name, p.installs.value])).toEqual([['Tenra', 30], ['Без проекта', 2]]);
    expect(body.total.installs.value).toBe(32);
    expect(body.sources).toEqual([
      expect.objectContaining({ source: 'revenuecat', configured: true, lastOkAt: null, dataUntil: null }),
      expect.objectContaining({ source: 'appstore_sales', configured: true, lastOkAt: NOW.toISOString(), dataUntil: '2026-11-20' }),
      expect.objectContaining({ source: 'apple_ads', configured: false }),
      expect.objectContaining({ source: 'posthog', configured: false }),
    ]);
  });

  it('Claude\'s tips go out once they have products, not while a try is in progress', async () => {
    const at = new Date('2026-11-20T03:00:00Z');
    await store.patchSettings({ promoAdvice: { at, from: '2026-11-13', to: '2026-11-19', products: [] } });
    expect((await (await handleMetrics(get(), deps())).json()).advice).toBeNull();
    const products = [{ product: 'Tenra', tips: ['Ответить на отзывы'] }];
    await store.patchSettings({ promoAdvice: { at, from: '2026-11-13', to: '2026-11-19', products } });
    expect((await (await handleMetrics(get(), deps())).json()).advice).toMatchObject({ from: '2026-11-13', products });
  });

  it('spend in two currencies is not added up into one number', async () => {
    await store.upsertMetricDays([row('1', 'ad_spend', 'apple_ads', 5), { ...row('2', 'ad_spend', 'apple_ads', 1000), unit: 'KZT' }]);
    const body = (await (await handleMetrics(get(), deps())).json()) as { total: { adSpend: { amount: number; currency: string }[] } };
    expect(body.total.adSpend).toEqual([{ amount: 1000, currency: 'KZT' }, { amount: 5, currency: 'USD' }]);
  });

  it('the revenue total keeps a product that has only gross revenue next to one with net', async () => {
    await store.upsertMetricDays([
      { ...row('rc:a', 'revenue_net', 'revenuecat', 10), unit: 'USD' },
      { ...row('rc:a', 'revenue_gross', 'revenuecat', 14), unit: 'USD' },
      { ...row('rc:b', 'revenue_gross', 'revenuecat', 7), unit: 'USD' },
    ]);
    await store.patchSettings({ revenuecatProjects: { a: { name: 'A', projectId: null }, b: { name: 'B', projectId: null } } });
    const body = (await (await handleMetrics(get(), deps())).json()) as { total: { revenue: { amount: number; currency: string }[]; revenueNet: boolean } };
    expect(body.total.revenue).toEqual([{ amount: 17, currency: 'USD' }]);
    expect(body.total.revenueNet).toBe(false);
  });

  it('sales are «data until» the last day App Store has reported, even a day with no downloads', async () => {
    await store.upsertMetricDays([row('1', 'installs', 'appstore_sales', 3, '2026-11-20')]);
    await store.markMetricReads('appstore_sales', ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23'], true, NOW);
    await store.markMetricReads('appstore_sales', ['2026-11-24'], false, NOW);
    const body = (await (await handleMetrics(get(), deps())).json()) as {
      products: { dataUntil: Record<string, string> }[];
      sources: { source: string; dataUntil: string | null }[];
    };
    expect(body.products[0]!.dataUntil).toEqual({ appstore_sales: '2026-11-23' });
    expect(body.sources.find((x) => x.source === 'appstore_sales')!.dataUntil).toBe('2026-11-23');
  });
});
