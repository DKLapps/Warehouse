import { beforeEach, describe, expect, it } from 'vitest';
import type { MetricDay } from '@/lib/domain/metrics';
import { collectMetrics, type MetricClients } from '@/lib/metrics/collect';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

// NOW is 2026-11-25 07:00 UTC: yesterday is 24 November, 180 days back is 29 May.
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

let store: PgStore;
let asked: { source: string; key?: string; from: string; to: string }[];
let salesDays: string[];

const day = (source: MetricDay['source'], app: string, d: string, metric: MetricDay['metric'], value = 1): MetricDay => ({
  app, source, metric, day: d, value, unit: 'count',
});

function clients(over: Partial<MetricClients> = {}): MetricClients {
  return {
    revenuecat: {
      keys: ['sk_a'],
      fetch: async (key, from, to) => {
        asked.push({ source: 'revenuecat', key, from, to });
        return [{ project: { id: 'p1', name: 'Tenra' }, days: [day('revenuecat', 'rc:p1', to, 'trials_new')] }];
      },
    },
    appstore: {
      fetchDay: async (d) => {
        salesDays.push(d);
        return d >= '2026-11-24' ? 'not_yet' : [day('appstore_sales', '6761530361', d, 'installs', 3)];
      },
    },
    ads: {
      fetch: async (from, to) => {
        asked.push({ source: 'apple_ads', from, to });
        return [day('apple_ads', '6761530361', to, 'ad_taps')];
      },
    },
    posthog: {
      fetch: async (from, to) => {
        asked.push({ source: 'posthog', from, to });
        return [{ project: { id: '806327', name: 'Tenra' }, days: [day('posthog', 'ph:806327', to, 'app_active', 9)] }];
      },
    },
    ...over,
  };
}

beforeEach(async () => {
  ({ store } = await testStore());
  asked = [];
  salesDays = [];
});

describe('collectMetrics: RevenueCat and Apple Ads', () => {
  it('the first collection reads 180 days', async () => {
    const out = await collectMetrics(store, NOW, clients());
    expect(out).toMatchObject({ revenuecat: 'ok', apple_ads: 'ok' });
    expect(asked).toEqual([
      { source: 'revenuecat', key: 'sk_a', from: '2026-05-29', to: '2026-11-24' },
      { source: 'apple_ads', from: '2026-05-29', to: '2026-11-24' },
      { source: 'posthog', from: '2026-05-29', to: '2026-11-24' },
    ]);
    expect((await store.loadMetricDays('2026-01-01')).length).toBeGreaterThan(0);
  });

  it('once a UTC day: skipped the same day, the last 7 days again on the next', async () => {
    await collectMetrics(store, NOW, clients());
    asked = [];
    expect(await collectMetrics(store, at(10), clients())).toMatchObject({ revenuecat: 'skipped', apple_ads: 'skipped' });
    expect(asked).toEqual([]);
    // Just after midnight UTC, before the 03:00 digest: yesterday is there in time.
    await collectMetrics(store, new Date('2026-11-26T00:31:00Z'), clients());
    expect(asked).toEqual([
      { source: 'revenuecat', key: 'sk_a', from: '2026-11-19', to: '2026-11-25' },
      { source: 'apple_ads', from: '2026-11-19', to: '2026-11-25' },
      { source: 'posthog', from: '2026-11-19', to: '2026-11-25' },
    ]);
  });

  it('after an outage longer than a week, the gap is read too', async () => {
    await collectMetrics(store, NOW, clients());
    asked = [];
    await collectMetrics(store, at(20 * 24), clients());
    expect(asked.map((a) => [a.from, a.to])).toEqual([
      ['2026-11-25', '2026-12-14'],
      ['2026-11-25', '2026-12-14'],
      ['2026-11-25', '2026-12-14'],
    ]);
  });

  it('one failing source is recorded, does not stop the others, and is tried again after an hour', async () => {
    const broken = clients({ ads: { fetch: async () => Promise.reject(new Error('Apple Ads token: HTTP 401')) } });
    const out = await collectMetrics(store, NOW, broken);
    expect(out).toMatchObject({ apple_ads: 'Apple Ads token: HTTP 401', revenuecat: 'ok', appstore_sales: 'ok' });
    expect((await store.getSources()).find((s) => s.source === 'apple_ads')).toMatchObject({ lastErrorAt: NOW, note: 'Apple Ads token: HTTP 401' });
    expect((await collectMetrics(store, at(1 / 6), broken)).apple_ads).toBe('skipped');
    expect((await collectMetrics(store, at(61 / 60), broken)).apple_ads).toBe('Apple Ads token: HTTP 401');
  });

  it('a RevenueCat key that failed keeps its 180 days to read; the other key is not asked again', async () => {
    let badFails = true;
    const two = clients({
      revenuecat: {
        keys: ['sk_bad', 'sk_good'],
        fetch: async (key, from, to) => {
          asked.push({ source: 'revenuecat', key, from, to });
          if (key === 'sk_bad' && badFails) throw new Error('RevenueCat /projects: HTTP 500');
          const id = key === 'sk_bad' ? 'p1' : 'p2';
          return [{ project: { id, name: id }, days: [day('revenuecat', `rc:${id}`, to, 'trials_new')] }];
        },
      },
    });
    expect((await collectMetrics(store, NOW, two)).revenuecat).toMatch(/500/);
    expect((await store.loadMetricDays('2026-01-01')).some((r) => r.app === 'rc:p2')).toBe(true);
    asked = [];
    badFails = false;
    expect((await collectMetrics(store, at(2), two)).revenuecat).toBe('ok');
    expect(asked.filter((a) => a.source === 'revenuecat')).toEqual([{ source: 'revenuecat', key: 'sk_bad', from: '2026-05-29', to: '2026-11-24' }]);
  });

  it('a key added later gets its own 180 days', async () => {
    await collectMetrics(store, NOW, clients());
    asked = [];
    const more = clients();
    more.revenuecat!.keys = ['sk_a', 'sk_new'];
    await collectMetrics(store, at(2), more);
    expect(asked.filter((a) => a.source === 'revenuecat')).toEqual([{ source: 'revenuecat', key: 'sk_new', from: '2026-05-29', to: '2026-11-24' }]);
  });

  it('two keys that see the same project do not break the collection', async () => {
    const twice = clients();
    twice.revenuecat!.keys = ['sk_a', 'sk_a2'];
    expect((await collectMetrics(store, NOW, twice)).revenuecat).toBe('ok');
  });

  it('remembers RevenueCat project names, keeping the project the owner chose', async () => {
    await store.patchSettings({ revenuecatProjects: { p1: { name: 'Old name', projectId: 'chosen' } } });
    await collectMetrics(store, NOW, clients({ posthog: null }));
    expect((await store.getSettings()).revenuecatProjects).toEqual({ p1: { name: 'Tenra', projectId: 'chosen' } });
  });
});

describe('collectMetrics: App Store sales', () => {
  it('reads newest first, 15 reports a tick, and continues where it stopped', async () => {
    await collectMetrics(store, NOW, clients());
    expect(salesDays).toHaveLength(15);
    expect(salesDays.slice(0, 3)).toEqual(['2026-11-24', '2026-11-23', '2026-11-22']);
    expect(salesDays.at(-1)).toBe('2026-11-10');
    salesDays = [];
    await collectMetrics(store, at(1 / 60), clients());
    expect(salesDays[0]).toBe('2026-11-09');
    expect(salesDays).toHaveLength(15);
  });

  it('a day Apple has not published yet is no failure, and is asked again a few hours later', async () => {
    const out = await collectMetrics(store, NOW, clients());
    expect(out.appstore_sales).toBe('ok');
    salesDays = [];
    await collectMetrics(store, at(1), clients());
    expect(salesDays).not.toContain('2026-11-24');
    salesDays = [];
    await collectMetrics(store, at(3.1), clients());
    expect(salesDays[0]).toBe('2026-11-24');
  });

  it('a report never published for an older day counts as a day without downloads', async () => {
    const none = clients({ appstore: { fetchDay: async (d) => (salesDays.push(d), 'not_yet') } });
    await collectMetrics(store, NOW, none);
    salesDays = [];
    await collectMetrics(store, at(3.1), none);
    // Yesterday and the day before are asked again; the older ones are settled.
    expect(salesDays.slice(0, 2)).toEqual(['2026-11-24', '2026-11-23']);
    expect(salesDays).not.toContain('2026-11-22');
  });

  it('a failure halfway keeps the days already read, and the next try starts after them', async () => {
    let calls = 0;
    const flaky = clients({
      appstore: {
        fetchDay: async (d) => {
          salesDays.push(d);
          if (++calls === 10) throw new Error('App Store Connect salesReports: HTTP 500');
          return [day('appstore_sales', '6761530361', d, 'installs', 3)];
        },
      },
    });
    expect((await collectMetrics(store, NOW, flaky)).appstore_sales).toMatch(/500/);
    salesDays = [];
    await collectMetrics(store, at(61 / 60), flaky);
    expect(salesDays[0]).toBe('2026-11-15');
  });

  it('after an outage, the missing days are read again', async () => {
    const all = clients({ appstore: { fetchDay: async (d) => (salesDays.push(d), [day('appstore_sales', '1', d, 'installs')]) } });
    for (let t = 0; t < 13; t++) await collectMetrics(store, at(t / 60), all);
    salesDays = [];
    await collectMetrics(store, at(20 * 24), all);
    expect(salesDays.slice(0, 3)).toEqual(['2026-12-14', '2026-12-13', '2026-12-12']);
  });
});

describe('collectMetrics: in general', () => {
  it('a source without keys is «not configured» and never asked', async () => {
    const out = await collectMetrics(store, NOW, { revenuecat: null, appstore: null, ads: null, posthog: null });
    expect(out).toEqual({ revenuecat: 'not configured', appstore_sales: 'not configured', apple_ads: 'not configured', posthog: 'not configured' });
    expect(await store.getSources()).toEqual([]);
  });

  it('the result carries statuses only, never the numbers', async () => {
    const out = await collectMetrics(store, NOW, clients());
    expect(JSON.stringify(out)).not.toMatch(/\d{4}-\d{2}-\d{2}|installs|trials/);
  });

  it('a reply that is not JSON is named so, without quoting the reply', async () => {
    const out = await collectMetrics(store, NOW, clients({ ads: { fetch: async () => JSON.parse('<html>secret page</html>') } }));
    expect(out.apple_ads).toContain('not JSON');
    const note = (await store.getSources()).find((s) => s.source === 'apple_ads')?.note ?? '';
    expect(note).toContain('not JSON');
    expect(note).not.toContain('secret');
  });

  it('PostHog: read once a UTC day like the others, and its project names kept as ph:<id>', async () => {
    const out = await collectMetrics(store, NOW, clients());
    expect(out.posthog).toBe('ok');
    expect(asked).toContainEqual({ source: 'posthog', from: '2026-05-29', to: '2026-11-24' });
    expect((await store.getSettings()).revenuecatProjects['ph:806327']).toEqual({ name: 'Tenra', projectId: null });
    expect((await store.loadMetricDays('2026-11-24')).some((r) => r.source === 'posthog' && r.metric === 'app_active')).toBe(true);
    asked = [];
    expect((await collectMetrics(store, NOW, clients())).posthog).toBe('skipped');
  });
});
