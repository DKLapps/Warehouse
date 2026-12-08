import { appsFromDocs, parseReviews, type Review } from '@/lib/domain/feedback';
import type { Store } from '@/lib/store/store';
import { SourceError, es256Jwt } from './jwt';

/** App Store Connect's customer reviews: the same key as the sales reports, no vendor number. */

export interface ReviewsConfig {
  keyId: string;
  issuerId: string;
  privateKey: string;
}

export function reviewsConfig(env: Record<string, string | undefined>): ReviewsConfig | null {
  const keyId = env.ASC_KEY_ID?.trim();
  const issuerId = env.ASC_ISSUER_ID?.trim();
  const privateKey = env.ASC_KEY_P8?.trim();
  return keyId && issuerId && privateKey ? { keyId, issuerId, privateKey } : null;
}

export type FetchReviews = (app: string, projectId: string | null) => Promise<Review[]>;

/** The newest 100 reviews of one app. */
export function reviewsClient(cfg: ReviewsConfig, fetchFn: typeof fetch = fetch): FetchReviews {
  return async (app, projectId) => {
    const now = Math.floor(Date.now() / 1000);
    const jwt = es256Jwt(
      { alg: 'ES256', kid: cfg.keyId, typ: 'JWT' },
      { iss: cfg.issuerId, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' },
      cfg.privateKey,
    );
    const q = new URLSearchParams({ sort: '-createdDate', limit: '100' });
    const res = await fetchFn(`https://api.appstoreconnect.apple.com/v1/apps/${encodeURIComponent(app)}/customerReviews?${q}`, {
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new SourceError(res.status, 'App Store Connect customerReviews');
    return parseReviews(await res.json(), app, projectId);
  };
}

const HOUR = 3_600_000;
/** Reviews are read this often; a failure is tried again an hour later. */
const EVERY_MS = 6 * HOUR;
const RETRY_MS = HOUR;

/**
 * Runs from the tick: every 6 hours, the newest page of each app the passports name. One app
 * failing does not stop the others. The answer is a status only: the tick must not print texts.
 */
export async function collectReviews(store: Store, now: Date, fetchReviews: FetchReviews): Promise<string> {
  const h = (await store.getSources()).find((s) => s.source === 'appstore_reviews');
  const ok = h?.lastOkAt?.getTime() ?? 0;
  const err = h?.lastErrorAt?.getTime() ?? 0;
  if (now.getTime() - ok < EVERY_MS) return 'fresh';
  if (err > ok && now.getTime() - err < RETRY_MS) return 'backing off';

  const [snap, docs] = await Promise.all([store.loadSnapshot(now), store.listDocs({ bodies: false })]);
  const apps = appsFromDocs(snap.repos, docs);
  if (apps.length === 0) {
    await store.touchSource('appstore_reviews', now, true, 'в паспортах нет ссылок на App Store (links.store)');
    return 'no apps';
  }
  const failed: string[] = [];
  for (const { app, projectId } of apps) {
    try {
      await store.saveReviews(await fetchReviews(app, projectId), now);
    } catch (e) {
      const status = e instanceof SourceError ? e.status : 0;
      failed.push(status === 401 || status === 403 ? `${app}: HTTP ${status}, ключу нужна роль Customer Support (или App Manager)` : `${app}: ${status ? `HTTP ${status}` : 'нет ответа'}`);
    }
  }
  if (failed.length === apps.length) {
    await store.touchSource('appstore_reviews', now, false, failed.join('; ').slice(0, 300));
    return 'failed';
  }
  await store.touchSource('appstore_reviews', now, true, failed.length > 0 ? failed.join('; ').slice(0, 300) : null);
  return failed.length > 0 ? 'partial' : 'ok';
}

/** The reviews client the environment has a key for, or undefined. */
export function reviewsFromEnv(env: Record<string, string | undefined> = process.env): FetchReviews | undefined {
  const cfg = reviewsConfig(env);
  return cfg ? reviewsClient(cfg) : undefined;
}
