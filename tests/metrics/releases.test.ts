import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppBuild, AppVersion } from '@/lib/domain/releases';
import { SourceError } from '@/lib/metrics/jwt';
import { collectReleases, releasesClient, type ReleasesClient } from '@/lib/metrics/releases';
import { reviewsConfig } from '@/lib/metrics/reviews';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

const MIN = 60_000;
const DAY = 86_400_000;
let store: PgStore;

const version = (over: Partial<Omit<AppVersion, 'stateSince'>> = {}): Omit<AppVersion, 'stateSince'> => ({
  id: 'v1', app: '100', version: '1.4', state: 'READY_FOR_SALE', platform: 'IOS', createdAt: new Date(NOW.getTime() - 40 * DAY),
  buildNumber: '40', buildUploadedAt: new Date(NOW.getTime() - 30 * DAY), ...over,
});
const build = (over: Partial<AppBuild> = {}): AppBuild => ({
  id: 'b1', app: '100', number: '40', version: '1.4', uploadedAt: new Date(NOW.getTime() - 30 * DAY), processing: 'VALID', expired: false,
  expiresAt: new Date(NOW.getTime() + 60 * DAY), ...over,
});

beforeEach(async () => {
  ({ store } = await testStore());
  await store.ensureRepo('dkicekeeper/Tenra', 'main', 'Tenra');
  await store.ensureRepo('dkicekeeper/Platina', 'main', 'Platina');
  await store.replaceRepoDocs(
    'dkicekeeper/Tenra',
    [{ repo: 'dkicekeeper/Tenra', path: 'docs/project.md', kind: 'project', id: 'project', title: 'Tenra', status: 'live', fields: { links: { store: 'https://apps.apple.com/app/id100' } }, body: '', blobSha: 'a' }],
    't1',
    NOW,
  );
});

describe('the store', () => {
  it('knows when a version changed its state, but not for what it found at the first read', async () => {
    await store.saveAppReleases('100', [version(), version({ id: 'v2', version: '1.5', state: 'WAITING_FOR_REVIEW', createdAt: new Date(NOW.getTime() - DAY) })], [build()], NOW);
    expect((await store.listAppVersions()).map((v) => [v.id, v.stateSince])).toEqual([['v2', null], ['v1', null]]);

    const later = new Date(NOW.getTime() + 30 * MIN);
    await store.saveAppReleases(
      '100',
      [version(), version({ id: 'v2', version: '1.5', state: 'IN_REVIEW', createdAt: new Date(NOW.getTime() - DAY) }), version({ id: 'v3', version: '1.6', state: 'PREPARE_FOR_SUBMISSION', createdAt: later })],
      [build({ expired: true })],
      later,
    );
    const got = await store.listAppVersions();
    expect(got.map((v) => [v.id, v.state, v.stateSince])).toEqual([
      ['v3', 'PREPARE_FOR_SUBMISSION', later],
      ['v2', 'IN_REVIEW', later],
      ['v1', 'READY_FOR_SALE', null],
    ]);
    expect(await store.listAppBuilds(new Date(NOW.getTime() - 60 * DAY))).toEqual([build({ expired: true })]);
    expect(await store.listAppBuilds(NOW)).toEqual([]);
  });
});

describe('collectReleases', () => {
  const client = (over: Partial<ReleasesClient> = {}): ReleasesClient & { asked: string[] } => {
    const asked: string[] = [];
    return {
      asked,
      apps: async () => [
        { id: '100', name: 'Tenra', bundleId: 'kz.tenra' },
        { id: '200', name: 'Platina', bundleId: 'kz.dk.platina' },
        { id: '900', name: 'Old Thing', bundleId: 'com.old' },
      ],
      versions: async (app) => {
        asked.push(`versions ${app}`);
        return app === '100' ? [version()] : [];
      },
      builds: async (app) => {
        asked.push(`builds ${app}`);
        return app === '100' ? [build()] : [];
      },
      ...over,
    };
  };

  it('reads the apps of the team and the versions and builds of those it can place, every 30 minutes', async () => {
    const c = client();
    expect(await collectReleases(store, NOW, c)).toBe('ok');
    expect(c.asked.sort()).toEqual(['builds 100', 'builds 200', 'versions 100', 'versions 200']);
    const tenra = (await store.getRepo('dkicekeeper/Tenra'))!.projectId;
    const platina = (await store.getRepo('dkicekeeper/Platina'))!.projectId;
    expect((await store.listApps()).map((a) => [a.id, a.projectId])).toEqual([['900', null], ['200', platina], ['100', tenra]]);
    expect(await store.listAppVersions()).toEqual([{ ...version(), stateSince: null }]);
    const h = (await store.getSources()).find((s) => s.source === 'appstore_releases');
    expect(h?.note).toBe('без проекта: Old Thing');
    expect(await collectReleases(store, new Date(NOW.getTime() + 29 * MIN), c)).toBe('fresh');
    expect(await collectReleases(store, new Date(NOW.getTime() + 30 * MIN), c)).toBe('ok');
  });

  it('says which role the key lacks when Apple refuses it, and tries again an hour later', async () => {
    const refuse = client({
      apps: async () => {
        throw new SourceError(403, 'App Store Connect apps');
      },
    });
    expect(await collectReleases(store, NOW, refuse)).toBe('failed');
    const h = (await store.getSources()).find((s) => s.source === 'appstore_releases');
    expect(h?.note).toContain('App Manager');
    expect(await collectReleases(store, new Date(NOW.getTime() + 30 * MIN), refuse)).toBe('backing off');
    expect(await collectReleases(store, new Date(NOW.getTime() + 60 * MIN), client())).toBe('ok');
  });

  it('keeps the other apps when one fails', async () => {
    const c = client({
      versions: async (app) => {
        if (app === '200') throw new SourceError(500, 'App Store Connect appStoreVersions');
        return [version()];
      },
    });
    expect(await collectReleases(store, NOW, c)).toBe('partial');
    expect((await store.getSources()).find((s) => s.source === 'appstore_releases')?.note).toContain('Platina: HTTP 500');
    expect(await store.listAppVersions()).toHaveLength(1);
  });
});

describe('releasesClient', () => {
  it('asks Apple with a signed token and reads apps, versions and builds', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const cfg = reviewsConfig({ ASC_KEY_ID: 'K', ASC_ISSUER_ID: 'I', ASC_KEY_P8: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })!;
    const urls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      expect(String((init?.headers as Record<string, string>).Authorization)).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      if (url.includes('/v1/apps?')) return Response.json({ data: [{ type: 'apps', id: '1', attributes: { name: 'Tenra', bundleId: 'kz.tenra' } }] });
      if (url.includes('appStoreVersions')) return Response.json({ data: [{ type: 'appStoreVersions', id: 'v', attributes: { versionString: '1.0', appStoreState: 'READY_FOR_SALE', createdDate: '2026-11-01T00:00:00Z' } }] });
      return Response.json({ data: [{ type: 'builds', id: 'b', attributes: { version: '7', uploadedDate: '2026-11-01T00:00:00Z' } }] });
    }) as typeof fetch;
    const c = releasesClient(cfg, fetchFn);
    expect(await c.apps()).toEqual([{ id: '1', name: 'Tenra', bundleId: 'kz.tenra' }]);
    expect(await c.versions('1')).toEqual([expect.objectContaining({ id: 'v', version: '1.0', state: 'READY_FOR_SALE' })]);
    expect(await c.builds('1')).toEqual([expect.objectContaining({ id: 'b', number: '7' })]);
    expect(urls[1]).toContain('/v1/apps/1/appStoreVersions?filter%5Bplatform%5D=IOS&include=build');
    expect(urls[2]).toContain('/v1/builds?filter%5Bapp%5D=1&sort=-uploadedDate');
    const failing = releasesClient(cfg, (async () => new Response('{"errors":[{"detail":"secret"}]}', { status: 403 })) as typeof fetch);
    await expect(failing.apps()).rejects.toThrow('App Store Connect apps: HTTP 403');
  });
});
