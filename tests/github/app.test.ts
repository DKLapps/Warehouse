import { generateKeyPairSync, createVerify } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createGithubApp } from '@/lib/github/app';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, minutesAgo, pr as prFactory } from '../helpers/factories';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const REPO = 'dkicekeeper/Platina';

type Call = { method: string; path: string; auth: string | null };
let calls: Call[];
let routes: Record<string, (call: Call) => unknown>;
let store: PgStore;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const call: Call = {
    method: init?.method ?? 'GET',
    path: url.pathname + url.search,
    auth: new Headers(init?.headers).get('authorization'),
  };
  calls.push(call);
  const key = `${call.method} ${url.pathname}`;
  const route = routes[key];
  if (!route) return json({ message: `no route for ${key}` }, 404);
  const out = route(call);
  return out instanceof Response ? out : json(out);
};

const app = () => createGithubApp({ appId: '12345', privateKey: PEM, fetchImpl: fakeFetch });

const ghPr = (over: Record<string, unknown> = {}) => ({
  number: 3,
  title: 'InfoTip',
  state: 'open',
  draft: false,
  merged: false,
  mergeable: true,
  head: { ref: 'claude/infotip-a1', sha: 'aaa111' },
  created_at: '2026-11-25T05:30:00Z',
  updated_at: '2026-11-25T06:00:00Z',
  ...over,
});

beforeEach(async () => {
  ({ store } = await testStore());
  calls = [];
  routes = {
    'GET /app/installations': () => [{ id: 77 }],
    'POST /app/installations/77/access_tokens': () => ({ token: 'ghs_inst', expires_at: new Date(Date.now() + 3600_000).toISOString() }),
    'GET /installation/repositories': () => ({ repositories: [{ full_name: REPO, name: 'Platina', default_branch: 'main' }] }),
    [`GET /repos/${REPO}/pulls`]: () => [ghPr({ mergeable: undefined })],
    [`GET /repos/${REPO}/pulls/3`]: () => ghPr(),
  };
});

describe('authentication', () => {
  it('signs app requests with an RS256 JWT for the app id, and repository requests with the installation token', async () => {
    await app().resync(store, NOW);
    const first = calls.find((c) => c.path.startsWith('/app/installations'));
    const jwt = first?.auth?.replace('Bearer ', '') ?? '';
    const [h, p, sig] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    expect(claims.iss).toBe('12345');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
    expect(calls.find((c) => c.path.startsWith(`/repos/${REPO}/pulls`))?.auth).toBe('Bearer ghs_inst');
  });

  it('reuses the installation token between calls', async () => {
    const a = app();
    await a.resync(store, NOW);
    await a.resync(store, NOW);
    expect(calls.filter((c) => c.path.endsWith('/access_tokens'))).toHaveLength(1);
  });

  it('reports a GitHub error with its status', async () => {
    routes['GET /app/installations'] = () => json({ message: 'Bad credentials' }, 401);
    await expect(app().resync(store, NOW)).rejects.toThrow(/401.*Bad credentials/);
  });
});

describe('resync', () => {
  it('registers repositories and stores open PRs with mergeable, asking nothing about builds or commits', async () => {
    await app().resync(store, NOW);
    expect((await store.loadSnapshot()).repos).toMatchObject([{ fullName: REPO, defaultBranch: 'main' }]);
    expect(await store.getPr(REPO, 3)).toMatchObject({ state: 'open', mergeable: true });
    expect(calls.some((c) => c.path.includes('/actions/') || c.path.includes('/commits'))).toBe(false);
  });

  it('closes a stored PR that GitHub no longer lists as open', async () => {
    await store.upsertPr(prFactory({ repo: REPO, number: 8, updatedAt: minutesAgo(600) }));
    routes[`GET /repos/${REPO}/pulls/8`] = () => ghPr({ number: 8, state: 'closed', merged: true, updated_at: NOW.toISOString() });
    await app().resync(store, NOW);
    expect((await store.getPr(REPO, 8))?.state).toBe('merged');
  });

  it('counts as drift what webhooks should have told it long ago, and nothing that is merely fresh', async () => {
    const a = app();
    expect(await a.resync(store, NOW)).toEqual({ drift: 0 }); // PR #3 was updated an hour ago in the fixture… but is new to an empty store
    // A PR the store has as open, which GitHub closed 30 minutes ago.
    await store.upsertPr(prFactory({ repo: REPO, number: 8, updatedAt: minutesAgo(600) }));
    routes[`GET /repos/${REPO}/pulls/8`] = () => ghPr({ number: 8, state: 'closed', merged: true, updated_at: minutesAgo(30).toISOString() });
    expect(await a.resync(store, NOW)).toEqual({ drift: 1 });
    expect(await a.resync(store, NOW)).toEqual({ drift: 0 });
  });

  it('a change from the last few minutes is not drift: its webhook may still be on the way', async () => {
    const a = app();
    await a.resync(store, NOW);
    await store.upsertPr(prFactory({ repo: REPO, number: 8, updatedAt: minutesAgo(600) }));
    routes[`GET /repos/${REPO}/pulls/8`] = () => ghPr({ number: 8, state: 'closed', updated_at: minutesAgo(2).toISOString() });
    expect(await a.resync(store, NOW)).toEqual({ drift: 0 });
  });

  it('one repository failing does not stop the others, and the error is reported', async () => {
    routes['GET /installation/repositories'] = () => ({
      repositories: [
        { full_name: 'dkicekeeper/Broken', name: 'Broken', default_branch: 'main' },
        { full_name: REPO, name: 'Platina', default_branch: 'main' },
      ],
    });
    await expect(app().resync(store, NOW)).rejects.toThrow(/dkicekeeper\/Broken/);
    expect(await store.getPr(REPO, 3)).not.toBeNull();
  });
});

describe('actions', () => {
  it('failedDeliveriesSince counts deliveries that did not get a 2xx', async () => {
    routes['GET /app/hook/deliveries'] = () => [
      { delivered_at: minutesAgo(5).toISOString(), status_code: 500 },
      { delivered_at: minutesAgo(10).toISOString(), status_code: 200 },
      { delivered_at: minutesAgo(20).toISOString(), status_code: 0 },
      { delivered_at: minutesAgo(90).toISOString(), status_code: 500 },
    ];
    expect(await app().failedDeliveriesSince(minutesAgo(60))).toBe(2);
  });
});

describe('webhook buffer', () => {
  const delivery = (id: number, minutes: number, status_code: number, event = 'pull_request') => ({
    id,
    guid: `g-${id}`,
    delivered_at: minutesAgo(minutes).toISOString(),
    status_code,
    event,
  });
  /** The log in pages of two, newest first, with GitHub's cursor in the Link header. */
  const paged = (all: ReturnType<typeof delivery>[]) => (call: Call) => {
    const cursor = Number(new URL(`https://x${call.path}`).searchParams.get('cursor') ?? 0);
    const page = all.slice(cursor, cursor + 2);
    const next = cursor + 2 < all.length ? `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=${cursor + 2}>; rel="next"` : null;
    return new Response(JSON.stringify(page), { status: 200, headers: next ? { link: next } : {} });
  };

  it('flushedSince finds a delivery answered 201 in the window, on a later page too', async () => {
    routes['GET /app/hook/deliveries'] = paged([delivery(5, 1, 202), delivery(4, 5, 200), delivery(3, 20, 201), delivery(2, 90, 201)]);
    expect(await app().flushedSince(minutesAgo(60))).toBe(true);
  });

  it('flushedSince stops at the window and says no when the last 201 is older', async () => {
    routes['GET /app/hook/deliveries'] = paged([delivery(5, 1, 202), delivery(4, 5, 200), delivery(3, 70, 202), delivery(2, 90, 201)]);
    expect(await app().flushedSince(minutesAgo(60))).toBe(false);
    // The page that already reaches past the window is the last one read.
    expect(calls.filter((c) => c.path.startsWith('/app/hook/deliveries'))).toHaveLength(2);
  });

  it('bufferedSince reads back the deliveries answered 202, oldest first, with their payloads', async () => {
    routes['GET /app/hook/deliveries'] = paged([
      delivery(6, 1, 202, 'push'),
      delivery(5, 5, 200, 'check_run'),
      delivery(4, 10, 201),
      delivery(3, 30, 202),
      delivery(2, 90, 202),
    ]);
    routes['GET /app/hook/deliveries/6'] = () => ({ id: 6, request: { payload: { ref: 'refs/heads/main' } } });
    routes['GET /app/hook/deliveries/3'] = () => ({ id: 3, request: { payload: { action: 'closed' } } });
    const got = await app().bufferedSince(minutesAgo(60));
    expect(got).toEqual([
      { guid: 'g-3', event: 'pull_request', deliveredAt: minutesAgo(30), payload: { action: 'closed' } },
      { guid: 'g-6', event: 'push', deliveredAt: minutesAgo(1), payload: { ref: 'refs/heads/main' } },
    ]);
    expect(calls.some((c) => c.path.startsWith('/app/hook/deliveries/2'))).toBe(false);
    expect(calls.filter((c) => c.path.startsWith('/app/hook/deliveries')).every((c) => c.auth !== 'Bearer ghs_inst')).toBe(true);
  });
});

describe('createFile', () => {
  const put = `PUT /repos/${REPO}/contents/docs/backlog/2026-12-15-idea.md`;

  it('asks once more with a fresh token when a reused one is refused (a permission granted within its hour)', async () => {
    const a = app();
    await a.resync(store, NOW);
    let n = 0;
    routes['POST /app/installations/77/access_tokens'] = () => ({
      token: `ghs_${++n}`,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    routes[put] = (c) => (c.auth === 'Bearer ghs_inst' ? json({ message: 'no' }, 403) : { content: { html_url: 'https://x/f' } });
    expect(await a.createFile(REPO, 'main', 'docs/backlog/2026-12-15-idea.md', 'x', 'm')).toBe('https://x/f');
    expect(calls.filter((c) => c.path.endsWith('/contents/docs/backlog/2026-12-15-idea.md'))).toHaveLength(2);
  });

  it('gives up as denied when the fresh token is refused too', async () => {
    routes[put] = () => json({ message: 'no' }, 403);
    await expect(app().createFile(REPO, 'main', 'docs/backlog/2026-12-15-idea.md', 'x', 'm')).rejects.toMatchObject({ reason: 'denied' });
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
  });

  it('a taken name is reported as exists, without a retry', async () => {
    routes[put] = () => json({ message: 'sha' }, 422);
    await expect(app().createFile(REPO, 'main', 'docs/backlog/2026-12-15-idea.md', 'x', 'm')).rejects.toMatchObject({ reason: 'exists' });
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
});
