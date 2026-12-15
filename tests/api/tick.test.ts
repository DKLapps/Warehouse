import { beforeEach, describe, expect, it } from 'vitest';
import { handleTick, tickIfDue } from '@/lib/api/tick';
import type { GithubApp } from '@/lib/github/app';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, minutesAgo } from '../helpers/factories';

const TOKEN = 'cron_secret';
let store: PgStore;
let log: string[];
let github: GithubApp;
let failedDeliveries: number;
let drift: number;
let migrations: string[];
let docsError: string | null;
let docsLog: string[];
let drains: Date[];

beforeEach(async () => {
  ({ store } = await testStore());
  log = [];
  failedDeliveries = 0;
  drift = 0;
  migrations = [];
  github = {
    resync: async () => {
      log.push('resync');
      return { drift };
    },
    failedDeliveriesSince: async () => failedDeliveries,
    flushedSince: async () => true,
    bufferedSince: async (since) => {
      drains.push(since);
      return [];
    },
    syncDocs: async (_store, _now, opts) => {
      docsLog.push(opts?.all ? 'docs:all' : 'docs');
      if (docsError) throw new Error(docsError);
      return { read: 1, changed: 1 };
    },
    listFiles: async () => [],
    createFile: async () => '',
  };
  docsError = null;
  docsLog = [];
  drains = [];
});

const post = (auth: string | null = `Bearer ${TOKEN}`) =>
  new Request('https://w.example/api/cron/tick', { method: 'POST', headers: auth ? { authorization: auth } : {}, body: '{}' });

const tick = (over: Partial<Parameters<typeof handleTick>[1]> = {}, req = post()) =>
  handleTick(req, {
    store,
    now: NOW,
    token: TOKEN,
    github,
    migrate: async () => migrations,
    recompute: async () => {
      log.push('recompute');
      return { sent: 0, edited: 0, failed: 0 };
    },
    ...over,
  });

describe('tick', () => {
  it('requires the cron token', async () => {
    for (const auth of [null, 'Bearer nope']) {
      const res = await tick({}, post(auth));
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('');
    }
    expect(log).toEqual([]);
  });

  it('records which clock called it, once it is let in', async () => {
    await tick({ clock: 'vercel_cron' }, post('Bearer nope'));
    expect((await store.getSources()).find((s) => s.source === 'vercel_cron')).toBeUndefined();
    await tick({ clock: 'vercel_cron' });
    await tick({ clock: 'actions_schedule', now: minutesAgo(-5) });
    const sources = await store.getSources();
    expect(sources.find((s) => s.source === 'vercel_cron')).toMatchObject({ lastOkAt: NOW, lastErrorAt: null });
    expect(sources.find((s) => s.source === 'actions_schedule')).toMatchObject({ lastOkAt: minutesAgo(-5) });
  });

  it('applies pending migrations first and reports them', async () => {
    migrations = ['0001_schema', '0002_seed_projects'];
    expect(await (await tick()).json()).toMatchObject({ migrated: ['0001_schema', '0002_seed_projects'], resync: 'ok' });
  });

  it('a failing migration stops the tick with a 500 before anything else runs', async () => {
    const res = await tick({
      migrate: async () => {
        throw new Error('relation "items" already exists');
      },
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ migrate: 'relation "items" already exists' });
    expect(log).toEqual([]);
  });

  it('first run: resyncs GitHub, then recomputes, and records the resync as healthy', async () => {
    const res = await tick();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resync: 'ok', recompute: { sent: 0, edited: 0, failed: 0 } });
    expect(log).toEqual(['resync', 'recompute']);
    expect((await store.getSources()).find((s) => s.source === 'github_resync')).toMatchObject({ lastOkAt: NOW });
  });

  it('resyncs again only once the last attempt is 55 minutes old: every hourly tick, not more', async () => {
    await store.touchSource('github_resync', minutesAgo(54), true);
    expect(await (await tick()).json()).toMatchObject({ resync: 'skipped' });
    await store.touchSource('github_resync', minutesAgo(55), true);
    expect(await (await tick()).json()).toMatchObject({ resync: 'ok' });
    expect(log).toEqual(['recompute', 'resync', 'recompute']);
  });

  it('a failed attempt also waits before the next one', async () => {
    await store.touchSource('github_resync', minutesAgo(120), true);
    await store.touchSource('github_resync', minutesAgo(5), false, 'boom');
    expect(await (await tick()).json()).toMatchObject({ resync: 'skipped' });
  });

  it('a resync failure is recorded and does not stop the recompute', async () => {
    github.resync = async () => {
      throw new Error('GitHub GET /app/installations → 401 Bad credentials');
    };
    const res = await tick();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resync: 'GitHub GET /app/installations → 401 Bad credentials', recompute: { sent: 0 } });
    expect(log).toEqual(['recompute']);
    expect((await store.getSources()).find((s) => s.source === 'github_resync')).toMatchObject({
      lastOkAt: null,
      lastErrorAt: NOW,
      note: 'GitHub GET /app/installations → 401 Bad credentials',
    });
  });

  it('a recompute failure is reported with a 500, so the scheduler’s log shows it', async () => {
    const res = await tick({
      recompute: async () => {
        throw new Error('db down');
      },
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ resync: 'ok', recompute: 'db down' });
  });

  it('flags undelivered webhooks found during the resync', async () => {
    failedDeliveries = 3;
    await tick();
    expect((await store.getSources()).find((s) => s.source === 'github_webhook')).toMatchObject({
      lastErrorAt: NOW,
      note: 'GitHub не смог доставить вебхуков за последний час: 3',
    });
  });

  it('flags webhooks as lost when a resync finds changes no webhook reported', async () => {
    await store.touchSource('github_resync', minutesAgo(60), true);
    await store.touchSource('github_webhook', minutesAgo(300), true);
    drift = 4;
    await tick();
    expect((await store.getSources()).find((s) => s.source === 'github_webhook')).toMatchObject({
      lastErrorAt: NOW,
      note: 'сверка нашла изменения, о которых вебхуки не сообщили: 4',
    });
  });

  it('does not read the very first resync as lost webhooks: everything is new then', async () => {
    drift = 40;
    await tick();
    expect((await store.getSources()).find((s) => s.source === 'github_webhook')).toBeUndefined();
  });

  it('without a configured GitHub App it only recomputes', async () => {
    const res = await tick({ github: null });
    expect(await res.json()).toMatchObject({ resync: 'not configured' });
    expect(log).toEqual(['recompute']);
  });

  it('after a resync, old events are pruned', async () => {
    await store.recordEvent('github_webhook', 'old', {}, minutesAgo(15 * 1440));
    await tick();
    expect(await store.recordEvent('github_webhook', 'old', {}, NOW)).toBe('new');
  });
});

describe('heartbeat: the tick that rides on ordinary traffic', () => {
  const beat = (now = NOW) =>
    tickIfDue({
      store,
      now,
      github,
      migrate: async () => migrations,
      recompute: async () => {
        log.push('recompute');
        return { sent: 0, edited: 0, failed: 0 };
      },
    });

  it('runs a full tick when none has run for an hour', async () => {
    expect(await beat()).toBe(true);
    expect(log).toEqual(['resync', 'recompute']);
  });

  it('does nothing within an hour of the last one, however many requests arrive', async () => {
    await beat();
    log = [];
    expect(await beat(minutesAgo(-1))).toBe(false);
    expect(await beat(minutesAgo(-59))).toBe(false);
    expect(log).toEqual([]);
    expect(await beat(minutesAgo(-61))).toBe(true);
    expect(log).toEqual(['resync', 'recompute']);
  });

  it('a scheduled tick counts as a heartbeat too', async () => {
    await tick();
    log = [];
    expect(await beat(new Date(NOW.getTime() + 30_000))).toBe(false);
  });

  it('never throws: a failing tick must not break the request it rides on', async () => {
    const broken = Object.create(store) as PgStore;
    broken.getSources = async () => {
      throw new Error('db down');
    };
    await expect(
      tickIfDue({ store: broken, now: NOW, github, migrate: async () => [], recompute: async () => ({ sent: 0, edited: 0, failed: 0 }) }),
    ).resolves.toBe(false);
  });

  it('drains the webhook buffer on every tick, before the resync reads GitHub', async () => {
    github.bufferedSince = async () => {
      log.push('drain');
      return [];
    };
    await tick();
    expect(log).toEqual(['drain', 'resync', 'recompute']);
    expect((await store.getSources()).find((s) => s.source === 'github_drain')).toMatchObject({ lastOkAt: NOW });
  });

  it('between ticks, drains the buffer on ordinary traffic, at most every two minutes', async () => {
    await beat();
    drains = [];
    expect(await beat(minutesAgo(-1))).toBe(false);
    expect(drains).toHaveLength(0);
    expect(await beat(minutesAgo(-3))).toBe(false);
    expect(drains).toHaveLength(1);
    expect(log).toEqual(['resync', 'recompute']);
  });

  it('a drain that fails is recorded, waits like any other, and does not stop the tick', async () => {
    github.bufferedSince = async () => {
      throw new Error('GitHub GET /app/hook/deliveries → 502');
    };
    const res = await tick();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ buffer: 'GitHub GET /app/hook/deliveries → 502', resync: 'ok' });
    expect((await store.getSources()).find((s) => s.source === 'github_drain')).toMatchObject({ lastOkAt: null, lastErrorAt: NOW });
  });

  it('the heartbeat is not shown as a data source of its own', async () => {
    await beat();
    const { buildBoardView } = await import('@/lib/domain/board');
    const snap = await store.loadSnapshot();
    const view = buildBoardView(snap, [], await store.getSources(), NOW);
    expect(view.warnings).toEqual([]);
  });
});

describe('tick: project documents', () => {
  it('reads every repository on the first tick and records the source', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    const res = await tick();
    expect(docsLog).toContain('docs:all');
    expect((await res.json()).docs).toBe('ok');
    expect((await store.getSources()).find((s) => s.source === 'docs_sync')?.lastOkAt).toEqual(NOW);
  });

  it('reads only marked repositories between full reads, and nothing when none is marked', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    await store.replaceRepoDocs('o/r', [], 'none', minutesAgo(10));
    await store.touchSource('docs_sync', minutesAgo(10), true);
    await tick();
    expect(docsLog).toEqual([]);
    await store.markDocsDirty('o/r');
    await tick();
    expect(docsLog).toEqual(['docs']);
  });

  it('reads everything again an hour after the last full read', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    await store.replaceRepoDocs('o/r', [], 'none', minutesAgo(70));
    await store.touchSource('docs_sync', minutesAgo(56), true);
    await tick();
    expect(docsLog).toContain('docs:all');
  });

  it('records a failure and still recomputes', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    docsError = 'o/r: GitHub 404';
    const res = await tick();
    expect(res.status).toBe(200);
    expect((await res.json()).docs).toContain('404');
    expect(log).toContain('recompute');
    expect((await store.getSources()).find((s) => s.source === 'docs_sync')?.note).toContain('404');
  });
});

describe('tick: project documents come last', () => {
  it('recomputes before reading the docs, so a slow read never delays notifications', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    const order: string[] = [];
    await tick({
      github: { ...github, syncDocs: async () => (order.push('docs'), { read: 1, changed: 0 }) },
      recompute: async () => (order.push('recompute'), { sent: 0, edited: 0, failed: 0 }),
    });
    expect(order).toEqual(['recompute', 'docs']);
  });
});

describe('tick collects metrics', () => {
  it('runs the collector and answers with its statuses only', async () => {
    const res = await tick({
      metrics: {
        revenuecat: null,
        ads: null,
        posthog: null,
        appstore: { fetchDay: async (d) => [{ app: '1', source: 'appstore_sales', metric: 'installs', day: d, value: 42, unit: 'count' }] },
      },
    });
    const body = (await res.json()) as { metrics?: Record<string, string> };
    expect(body.metrics).toEqual({ revenuecat: 'not configured', appstore_sales: 'ok', apple_ads: 'not configured', posthog: 'not configured' });
    expect(JSON.stringify(body)).not.toContain('42');
    expect((await store.loadMetricDays('2026-01-01')).length).toBeGreaterThan(0);
  });

  it('a tick without metric clients skips them', async () => {
    const body = (await (await tick()).json()) as { metrics?: unknown };
    expect(body.metrics).toBe('not configured');
  });
});

describe('tick reads App Store reviews', () => {
  it('answers with a status, never a review’s text', async () => {
    await store.ensureRepo('o/app', 'main', 'App');
    await store.replaceRepoDocs(
      'o/app',
      [{ repo: 'o/app', path: 'docs/project.md', kind: 'project', id: 'project', title: 'App', status: 'live', fields: { links: { store: 'https://apps.apple.com/app/id77' } }, body: '', blobSha: 'a' }],
      't1',
      NOW,
    );
    const reviews = async (app: string, projectId: string | null) => [
      { id: 'r', app, projectId, rating: 1, title: 'Секретный текст', body: '', nickname: null, territory: null, createdAt: NOW, status: 'new' as const },
    ];
    const body = await (await tick({ reviews })).json();
    expect(body.reviews).toBe('ok');
    expect(JSON.stringify(body)).not.toContain('Секретный');
    expect(await store.listReviews()).toHaveLength(1);
  });
});

describe('tick reads App Store releases', () => {
  it('answers with a status, never a version or an app', async () => {
    await store.ensureRepo('o/app', 'main', 'App');
    const releases = {
      apps: async () => [{ id: '77', name: 'Секретное приложение App', bundleId: null }],
      versions: async (app: string) => [
        { id: 'v', app, version: '9.9.9', state: 'READY_FOR_SALE', platform: 'IOS', createdAt: NOW, buildNumber: null, buildUploadedAt: null },
      ],
      builds: async () => [],
    };
    const body = await (await tick({ releases })).json();
    expect(body.releases).toBe('ok');
    expect(JSON.stringify(body)).not.toContain('Секретное');
    expect(JSON.stringify(body)).not.toContain('9.9.9');
    expect(await store.listAppVersions()).toHaveLength(1);
  });
});

describe('tick reads app ratings', () => {
  it('answers with a status, never a number', async () => {
    await store.saveApps([{ id: '77', name: 'App', bundleId: null, projectId: null }], NOW);
    const ratings = async (apps: string[], country: string) => (country === 'us' ? [{ app: apps[0]!, country, average: 4.987, count: 31337 }] : []);
    const body = await (await tick({ ratings })).json();
    expect(body.ratings).toBe('ok');
    expect(JSON.stringify(body)).not.toContain('31337');
    expect(await store.loadRatings()).toEqual([{ app: '77', country: 'us', average: 4.987, count: 31337 }]);
  });
});

describe('tick asks Claude for tips on Friday', () => {
  const friday = new Date('2026-11-27T03:01:00Z'); // 08:01 in Almaty
  beforeEach(async () => {
    await store.patchSettings({ revenuecatProjects: { p1: { name: 'Tenra', projectId: null } } });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'revenue_net', day: '2026-11-25', value: 12, unit: 'USD' }]);
  });

  it('keeps the tips of known products, answers with a status, asks once a week', async () => {
    const prompts: string[] = [];
    const advise = async (prompt: string) => {
      prompts.push(prompt);
      return { products: [{ product: 'Tenra', tips: ['Запустить рекламу по ключу «бюджет»'] }, { product: 'Чужое', tips: ['x'] }] };
    };
    const body = await (await tick({ now: friday, advise })).json();
    expect(body.advice).toBe('ok');
    expect(JSON.stringify(body)).not.toContain('бюджет');
    expect(prompts[0]).toContain('## Tenra');
    expect(prompts[0]).toContain('Выручка: $12');
    expect((await store.getSettings()).promoAdvice).toMatchObject({ from: '2026-11-20', to: '2026-11-26', products: [{ product: 'Tenra', tips: ['Запустить рекламу по ключу «бюджет»'] }] });
    expect((await (await tick({ now: new Date(friday.getTime() + 2 * 3_600_000), advise })).json()).advice).toBe('not due');
    expect(prompts).toHaveLength(1);
  });

  it('records a failure and tries again an hour later', async () => {
    const body = await (await tick({ now: friday, advise: async () => { throw new Error('refusal'); } })).json();
    expect(body.advice).toBe('refusal');
    expect((await store.getSources()).find((s) => s.source === 'claude_advice')).toMatchObject({ note: 'refusal' });
    const later = new Date(friday.getTime() + 61 * 60_000);
    expect((await (await tick({ now: later, advise: async () => ({ products: [{ product: 'Tenra', tips: ['a'] }] }) })).json()).advice).toBe('ok');
  });

  it('is not asked on other days', async () => {
    let asked = false;
    const body = await (await tick({ advise: async () => ((asked = true), null) })).json();
    expect(body.advice).toBe('not due');
    expect(asked).toBe(false);
  });
});
