import { matchApps, parseApps, parseBuilds, parseVersions, type AppBuild, type AppVersion } from '@/lib/domain/releases';
import type { Store } from '@/lib/store/store';
import { SourceError, es256Jwt } from './jwt';
import { reviewsConfig, type ReviewsConfig } from './reviews';

/** App Store Connect's apps, App Store versions and TestFlight builds: the key of the reviews. */

export interface ReleasesClient {
  apps(): Promise<{ id: string; name: string; bundleId: string | null }[]>;
  versions(app: string): Promise<Omit<AppVersion, 'stateSince'>[]>;
  builds(app: string): Promise<AppBuild[]>;
}

export function releasesClient(cfg: ReviewsConfig, fetchFn: typeof fetch = fetch): ReleasesClient {
  const get = async (path: string, params: Record<string, string>, what: string): Promise<unknown> => {
    const now = Math.floor(Date.now() / 1000);
    const jwt = es256Jwt(
      { alg: 'ES256', kid: cfg.keyId, typ: 'JWT' },
      { iss: cfg.issuerId, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' },
      cfg.privateKey,
    );
    const res = await fetchFn(`https://api.appstoreconnect.apple.com${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new SourceError(res.status, `App Store Connect ${what}`);
    return res.json();
  };
  return {
    apps: async () => parseApps(await get('/v1/apps', { 'fields[apps]': 'name,bundleId', limit: '200' }, 'apps')),
    versions: async (app) =>
      parseVersions(
        await get(
          `/v1/apps/${encodeURIComponent(app)}/appStoreVersions`,
          { 'filter[platform]': 'IOS', include: 'build', 'fields[builds]': 'version,uploadedDate', limit: '10' },
          'appStoreVersions',
        ),
        app,
      ),
    builds: async (app) =>
      parseBuilds(
        await get(
          '/v1/builds',
          {
            'filter[app]': app,
            sort: '-uploadedDate',
            include: 'preReleaseVersion',
            'fields[builds]': 'version,uploadedDate,processingState,expired,expirationDate,preReleaseVersion',
            'fields[preReleaseVersions]': 'version',
            limit: '10',
          },
          'builds',
        ),
        app,
      ),
  };
}

const MINUTE = 60_000;
/** Releases are read this often; a failure is tried again an hour later. */
const EVERY_MS = 30 * MINUTE;
const RETRY_MS = 60 * MINUTE;

const failure = (e: unknown) => {
  const status = e instanceof SourceError ? e.status : 0;
  if (status === 401 || status === 403) return `HTTP ${status}, ключу нужна роль App Manager (или Admin)`;
  return status ? `HTTP ${status}` : 'нет ответа';
};

/**
 * Runs from the tick: every 30 minutes, the apps of the team, then each matched app's newest
 * versions and builds. One app failing does not stop the others. The answer is a status only.
 */
export async function collectReleases(store: Store, now: Date, client: ReleasesClient): Promise<string> {
  const h = (await store.getSources()).find((s) => s.source === 'appstore_releases');
  const ok = h?.lastOkAt?.getTime() ?? 0;
  const err = h?.lastErrorAt?.getTime() ?? 0;
  if (now.getTime() - ok < EVERY_MS) return 'fresh';
  if (err > ok && now.getTime() - err < RETRY_MS) return 'backing off';

  let listed: Awaited<ReturnType<ReleasesClient['apps']>>;
  try {
    listed = await client.apps();
  } catch (e) {
    await store.touchSource('appstore_releases', now, false, `приложения: ${failure(e)}`);
    return 'failed';
  }
  const [snap, docs] = await Promise.all([store.loadSnapshot(now), store.listDocs({ bodies: false })]);
  const apps = matchApps(listed, snap.repos, docs, snap.projects);
  await store.saveApps(apps, now);
  const mine = apps.filter((a) => a.projectId !== null);
  const failed: string[] = [];
  for (const a of mine) {
    try {
      const [versions, builds] = await Promise.all([client.versions(a.id), client.builds(a.id)]);
      await store.saveAppReleases(a.id, versions, builds, now);
    } catch (e) {
      failed.push(`${a.name}: ${failure(e)}`);
    }
  }
  const orphans = apps.filter((a) => a.projectId === null).map((a) => a.name);
  const note = [...failed, ...(orphans.length > 0 ? [`без проекта: ${orphans.join(', ')}`] : [])].join('; ').slice(0, 300) || null;
  if (mine.length > 0 && failed.length === mine.length) {
    await store.touchSource('appstore_releases', now, false, note);
    return 'failed';
  }
  await store.touchSource('appstore_releases', now, true, note);
  return mine.length === 0 ? 'no apps' : failed.length > 0 ? 'partial' : 'ok';
}

/** The releases client the environment has a key for, or undefined. */
export function releasesFromEnv(env: Record<string, string | undefined> = process.env): ReleasesClient | undefined {
  const cfg = reviewsConfig(env);
  return cfg ? releasesClient(cfg) : undefined;
}
