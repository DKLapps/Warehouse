import { beforeEach, describe, expect, it } from 'vitest';
import type { Rating } from '@/lib/domain/ratings';
import { STOREFRONTS } from '@/lib/domain/ratings';
import { collectRatings, lookupClient, RATINGS_PER_TICK } from '@/lib/metrics/ratings';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

let store: PgStore;
const DAY = NOW.toISOString().slice(0, 10);

beforeEach(async () => {
  ({ store } = await testStore());
  await store.saveApps(
    [
      { id: '111', name: 'Tenra', bundleId: 'kz.tenra', projectId: null },
      { id: '222', name: 'Platina', bundleId: 'kz.platina', projectId: null },
    ],
    NOW,
  );
});

describe('the store', () => {
  it('keeps the latest rating per app and country, apart from the metrics', async () => {
    await store.saveRatings([{ app: '111', country: 'kz', average: 4, count: 10 }], ['kz', 'us'], '2026-11-24', NOW);
    await store.saveRatings([{ app: '111', country: 'kz', average: 4.5, count: 12 }], ['kz'], DAY, NOW);
    expect(await store.loadRatings()).toEqual([{ app: '111', country: 'kz', average: 4.5, count: 12 }]);
    expect(await store.loadMetricDays('2026-01-01')).toEqual([]);
    expect(await store.ratingCountriesReadOn(DAY)).toEqual(new Set(['kz']));
    expect(await store.ratingCountriesReadOn('2026-11-24')).toEqual(new Set(['kz', 'us']));
  });
});

describe('collectRatings', () => {
  it('reads a few countries a tick, all the team’s apps in one request each, until the day is done', async () => {
    const asked: [string[], string][] = [];
    const lookup = async (apps: string[], country: string): Promise<Rating[]> => {
      asked.push([apps, country]);
      return country === 'kz' ? [{ app: '111', country, average: 4.8, count: 20 }] : [];
    };
    expect(await collectRatings(store, NOW, lookup)).toBe('ok');
    expect(asked).toHaveLength(RATINGS_PER_TICK);
    expect(asked[0]).toEqual([['111', '222'], 'us']);
    expect(await store.loadRatings()).toEqual([{ app: '111', country: 'kz', average: 4.8, count: 20 }]);
    // The next ticks go on where this one stopped, and stop when every storefront is read today.
    let ticks = 1;
    while ((await collectRatings(store, NOW, lookup)) === 'ok') ticks++;
    expect(new Set(asked.map(([, c]) => c))).toEqual(new Set(STOREFRONTS));
    expect(asked).toHaveLength(STOREFRONTS.length);
    expect(ticks).toBe(Math.ceil(STOREFRONTS.length / RATINGS_PER_TICK));
    expect(await collectRatings(store, NOW, lookup)).toBe('fresh');
    expect((await store.getSources()).find((s) => s.source === 'appstore_ratings')?.lastOkAt).toEqual(NOW);
  });

  it('keeps what it read when a country fails, and says so with a status only', async () => {
    const lookup = async (_apps: string[], country: string): Promise<Rating[]> => {
      if (country === 'cn') throw new Error('HTTP 503');
      return [];
    };
    expect(await collectRatings(store, NOW, lookup)).toBe('partial');
    const read = await store.ratingCountriesReadOn(DAY);
    expect(read.has('us')).toBe(true);
    expect(read.has('cn')).toBe(false);
    const h = (await store.getSources()).find((s) => s.source === 'appstore_ratings');
    expect(h?.lastOkAt).toEqual(NOW);
    expect(h?.note).toBe('не прочитано: cn');
  });

  it('marks an error when every country fails', async () => {
    const lookup = async (): Promise<Rating[]> => {
      throw new Error('down');
    };
    expect(await collectRatings(store, NOW, lookup)).toBe('failed');
    expect((await store.getSources()).find((s) => s.source === 'appstore_ratings')?.lastErrorAt).toEqual(NOW);
  });

  it('has nothing to read without apps', async () => {
    ({ store } = await testStore());
    expect(await collectRatings(store, NOW, async () => [])).toBe('no apps');
  });
});

describe('lookupClient', () => {
  it('asks Apple’s public lookup for the apps in one country', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ results: [{ trackId: 111, averageUserRating: 4.2, userRatingCount: 5 }] }));
    }) as unknown as typeof fetch;
    expect(await lookupClient(fetchFn)(['111', '222'], 'kz')).toEqual([{ app: '111', country: 'kz', average: 4.2, count: 5 }]);
    expect(urls).toEqual(['https://itunes.apple.com/lookup?id=111%2C222&country=kz&entity=software']);
  });

  it('fails on a refusal', async () => {
    const fetchFn = (async () => new Response('', { status: 403 })) as unknown as typeof fetch;
    await expect(lookupClient(fetchFn)(['111'], 'kz')).rejects.toThrow('HTTP 403');
  });
});
