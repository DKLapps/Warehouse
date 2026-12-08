import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Review } from '@/lib/domain/feedback';
import { SourceError } from '@/lib/metrics/jwt';
import { collectReviews, reviewsClient, reviewsConfig } from '@/lib/metrics/reviews';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

const HOUR = 3_600_000;
let store: PgStore;

const review = (over: Partial<Review> = {}): Review => ({
  id: 'r1', app: '6761530361', projectId: null, rating: 2, title: 'Плохо', body: 'Не входит', nickname: 'a', territory: 'KAZ',
  createdAt: new Date(NOW.getTime() - HOUR), status: 'new', ...over,
});

beforeEach(async () => {
  ({ store } = await testStore());
  await store.ensureRepo('dkicekeeper/Tenra', 'main', 'Tenra');
  await store.replaceRepoDocs(
    'dkicekeeper/Tenra',
    [{ repo: 'dkicekeeper/Tenra', path: 'docs/project.md', kind: 'project', id: 'project', title: 'Tenra', status: 'live', fields: { links: { store: 'https://apps.apple.com/app/id6761530361' } }, body: '', blobSha: 'a' }],
    't1',
    NOW,
  );
});

describe('the store', () => {
  it('keeps the owner’s status when a review is read again', async () => {
    await store.saveReviews([review()], NOW);
    expect(await store.setReviewStatus('r1', 'read')).toBe(true);
    await store.saveReviews([review({ body: 'Не входит, исправьте' })], NOW);
    const [r] = await store.listReviews();
    expect(r).toMatchObject({ id: 'r1', status: 'read', body: 'Не входит, исправьте', createdAt: new Date(NOW.getTime() - HOUR) });
    expect(await store.listReviews({ status: 'new' })).toEqual([]);
    expect(await store.setReviewStatus('nope', 'read')).toBe(false);
  });
});

describe('collectReviews', () => {
  it('reads the app each passport names, with its project, every six hours', async () => {
    const asked: [string, string | null][] = [];
    const fetchReviews = async (app: string, projectId: string | null) => {
      asked.push([app, projectId]);
      return [review({ projectId })];
    };
    expect(await collectReviews(store, NOW, fetchReviews)).toBe('ok');
    const tenra = (await store.getRepo('dkicekeeper/Tenra'))!.projectId;
    expect(asked).toEqual([['6761530361', tenra]]);
    expect((await store.listReviews())[0]?.projectId).toBe(tenra);
    expect(await collectReviews(store, new Date(NOW.getTime() + 5 * HOUR), fetchReviews)).toBe('fresh');
    expect(await collectReviews(store, new Date(NOW.getTime() + 6 * HOUR), fetchReviews)).toBe('ok');
    expect(asked).toHaveLength(2);
  });

  it('says which role the key lacks when Apple refuses it, and tries again an hour later', async () => {
    const refuse = async () => {
      throw new SourceError(403, 'App Store Connect customerReviews');
    };
    expect(await collectReviews(store, NOW, refuse)).toBe('failed');
    const h = (await store.getSources()).find((s) => s.source === 'appstore_reviews');
    expect(h?.note).toContain('Customer Support');
    expect(await collectReviews(store, new Date(NOW.getTime() + 30 * 60_000), refuse)).toBe('backing off');
    expect(await collectReviews(store, new Date(NOW.getTime() + HOUR), async () => [])).toBe('ok');
  });
});

describe('reviewsClient', () => {
  it('asks Apple for the newest reviews with a signed token and reads the answer', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const cfg = reviewsConfig({ ASC_KEY_ID: 'K', ASC_ISSUER_ID: 'I', ASC_KEY_P8: pem })!;
    expect(reviewsConfig({ ASC_KEY_ID: 'K' })).toBeNull();
    let url = '';
    let auth = '';
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      url = String(input);
      auth = String((init?.headers as Record<string, string>).Authorization);
      return Response.json({ data: [{ type: 'customerReviews', id: 'x', attributes: { rating: 4, body: 'ok', createdDate: '2026-12-01T00:00:00Z' } }] });
    }) as typeof fetch;
    const out = await reviewsClient(cfg, fetchFn)('123', 'p');
    expect(url).toBe('https://api.appstoreconnect.apple.com/v1/apps/123/customerReviews?sort=-createdDate&limit=100');
    expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(out).toEqual([expect.objectContaining({ id: 'x', rating: 4, projectId: 'p' })]);
    const failing = (async () => new Response('{"errors":[{"detail":"secret"}]}', { status: 403 })) as typeof fetch;
    await expect(reviewsClient(cfg, failing)('123', null)).rejects.toThrow('App Store Connect customerReviews: HTTP 403');
  });
});
