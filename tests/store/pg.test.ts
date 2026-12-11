import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DesiredItem } from '@/lib/domain/attention';
import { DEFAULT_SETTINGS } from '@/lib/domain/types';
import type { MetricDay } from '@/lib/domain/metrics';
import { PgStore, type Sql } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, minutesAgo, minutesFromNow, pr } from '../helpers/factories';

let store: PgStore;
let sql: Sql;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ store, sql, close } = await testStore());
});
afterEach(() => close());

const desired = (over: Partial<DesiredItem> = {}): DesiredItem => ({
  key: 'pr:o/r#3',
  kind: 'release_behind',
  level: 'request',
  projectId: null,
  text: 'PR #3 — не в TestFlight',
  sessionId: null,
  pr: { repo: 'o/r', number: 3 },
  repo: 'o/r',
  since: minutesAgo(10),
  ...over,
});

describe('settings', () => {
  it('start at the defaults', async () => {
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('remembers the moment before which every session is void', async () => {
    expect((await store.getSettings()).sessionsValidAfter).toBeNull();
    await store.patchSettings({ sessionsValidAfter: NOW });
    expect((await store.getSettings()).sessionsValidAfter).toEqual(NOW);
  });

  it('patch keeps the rest', async () => {
    const code = { code: 'abc', expiresAt: minutesFromNow(15) };
    await store.patchSettings({ quietEnd: '07:30', quietStart: '22:00', telegramLinkCode: code, lastDigestAt: NOW });
    expect(await store.getSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      quietEnd: '07:30',
      quietStart: '22:00',
      telegramLinkCode: code,
      lastDigestAt: NOW,
    });
    await store.patchSettings({ telegramLinkCode: null });
    expect((await store.getSettings()).telegramLinkCode).toBeNull();
    expect((await store.getSettings()).quietEnd).toBe('07:30');
  });
});

describe('repos and projects', () => {
  it('a new repository gets a project of the given name; a known one keeps its project', async () => {
    const first = await store.ensureRepo('o/AutoParts4x4', 'main', 'Baja.kz');
    const again = await store.ensureRepo('o/AutoParts4x4', 'master', 'ignored');
    expect(again.projectId).toBe(first.projectId);
    expect(again.defaultBranch).toBe('master');
    const snap = await store.loadSnapshot();
    expect(snap.projects).toEqual([{ id: first.projectId, name: 'Baja.kz' }]);
    expect(snap.repos).toEqual([{ fullName: 'o/AutoParts4x4', projectId: first.projectId, defaultBranch: 'master' }]);
  });

  it('moving a repository into another project drops the project left empty', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    const assets = await store.ensureRepo('o/tenra-assets', 'main', 'tenra-assets');
    await store.moveRepo('o/tenra-assets', tenra.projectId);
    await store.renameProject(tenra.projectId, 'Tenra!');
    const snap = await store.loadSnapshot();
    expect(snap.projects).toEqual([{ id: tenra.projectId, name: 'Tenra!' }]);
    expect(snap.repos.map((r) => r.projectId)).toEqual([tenra.projectId, tenra.projectId]);
    expect(assets.projectId).not.toBe(tenra.projectId);
  });
});

describe('pull requests', () => {
  it('round-trip', async () => {
    const p = pr({ number: 3, mergeable: null, sessionId: 'session_a' });
    await store.upsertPr(p);
    expect(await store.getPr('o/r', 3)).toEqual(p);
    expect(await store.getPr('o/r', 999)).toBeNull();
  });

  it('a full description without a session keeps the one stored', async () => {
    const p = pr({ number: 8, sessionId: 'session_abc' });
    await store.upsertPr(p);
    await store.upsertPr({ ...p, title: 'renamed', sessionId: null });
    expect(await store.getPr('o/r', 8)).toMatchObject({ title: 'renamed', sessionId: 'session_abc' });
  });

  it('upsert overwrites', async () => {
    const p = pr({ number: 3 });
    await store.upsertPr(p);
    await store.upsertPr({ ...p, state: 'merged', checks: 'failure' });
    expect(await store.getPr('o/r', 3)).toMatchObject({ state: 'merged', checks: 'failure' });
  });

  it('the snapshot holds the projects, their repositories and the open PRs', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    for (const p of [pr({ number: 1 }), pr({ number: 2, state: 'merged' })]) await store.upsertPr(p);
    const snap = await store.loadSnapshot();
    expect(snap.prs.map((p) => p.number)).toEqual([1]);
    expect(snap.repos.map((r) => r.fullName)).toEqual(['o/r']);
    expect(snap.projects.map((p) => p.name)).toEqual(['R']);
    expect(Object.keys(snap).sort()).toEqual(['projects', 'prs', 'repos']);
  });
});

describe('items', () => {
  it('inserts, patches, and keeps resolved items out of the live set', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const [item] = await store.loadItems();
    expect(item).toMatchObject({
      ...desired(),
      status: 'open',
      firstSeenAt: NOW,
      notifiedAt: null,
      telegramMessageId: null,
      dismissedText: null,
      snoozedUntil: null,
      resolvedAt: null,
    });
    const id = item?.id as string;
    await store.patchItem(id, { status: 'dismissed', dismissedText: 'PR #3 — не в TestFlight' });
    expect(await store.getItem(id)).toMatchObject({ status: 'dismissed', dismissedText: 'PR #3 — не в TestFlight' });
    await store.applyItemChanges({ insert: [], update: [{ id, patch: { status: 'resolved', resolvedAt: NOW } }] }, NOW);
    expect(await store.loadItems()).toEqual([]);
    expect(await store.getItem(id)).toMatchObject({ status: 'resolved', resolvedAt: NOW });
  });

  it('inserting a key that is already live is ignored, not an error', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    await store.applyItemChanges({ insert: [desired({ text: 'другой текст' })], update: [] }, NOW);
    const items = await store.loadItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe('PR #3 — не в TestFlight');
  });

  it('a resolved key can live again as a new item', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const [first] = await store.loadItems();
    await store.patchItem(first?.id as string, { status: 'resolved', resolvedAt: NOW });
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const [second] = await store.loadItems();
    expect(second?.id).not.toBe(first?.id);
  });

  it('clearing fields through a patch stores nulls', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const id = (await store.loadItems())[0]?.id as string;
    await store.patchItem(id, { status: 'snoozed', snoozedUntil: minutesFromNow(60) });
    await store.patchItem(id, { status: 'open', snoozedUntil: null, notifiedAt: null });
    expect(await store.getItem(id)).toMatchObject({ status: 'open', snoozedUntil: null });
  });

  it('only one worker wins the right to notify; the claim lapses after two minutes', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const id = (await store.loadItems())[0]?.id as string;
    expect(await store.claimNotify([id], NOW)).toBe(true);
    expect(await store.claimNotify([id], minutesFromNow(1))).toBe(false);
    expect(await store.claimNotify([id], minutesFromNow(3))).toBe(true);
  });

  it('a claim over several items is all or nothing', async () => {
    await store.applyItemChanges({ insert: [desired(), desired({ key: 'pr:o/r#4' })], update: [] }, NOW);
    const [a, b] = (await store.loadItems()).map((i) => i.id) as [string, string];
    expect(await store.claimNotify([a], NOW)).toBe(true);
    expect(await store.claimNotify([a, b], NOW)).toBe(false);
    expect(await store.claimNotify([b], NOW)).toBe(true);
  });

  it('markNotified records the time, the message and the text sent', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    const id = (await store.loadItems())[0]?.id as string;
    await store.markNotified([id], NOW, 77, { [id]: 'отправленный текст' });
    expect(await store.getItem(id)).toMatchObject({ notifiedAt: NOW, telegramMessageId: 77, notifiedText: 'отправленный текст' });
  });
});

describe('sources and events', () => {
  it('remembers the last success and the last failure separately', async () => {
    await store.touchSource('github_webhook', minutesAgo(10), true);
    await store.touchSource('github_webhook', minutesAgo(5), false, '3 доставки не прошли');
    expect(await store.getSources()).toEqual([
      { source: 'github_webhook', lastOkAt: minutesAgo(10), lastErrorAt: minutesAgo(5), note: '3 доставки не прошли' },
    ]);
    await store.touchSource('github_webhook', NOW, true);
    expect((await store.getSources())[0]).toMatchObject({ lastOkAt: NOW, lastErrorAt: minutesAgo(5), note: null });
  });

  it('stores the payload as JSON, not as a string that contains JSON', async () => {
    await store.recordEvent('github_webhook', 'd7', { action: 'opened', n: 3 }, NOW);
    const [row] = await sql.query<{ kind: string; action: string }>(
      `select jsonb_typeof(payload) as kind, payload->>'action' as action from events where delivery_id = 'd7'`,
    );
    expect(row).toEqual({ kind: 'object', action: 'opened' });
  });

  it('tells a new delivery from a repeated one, and prunes old ones', async () => {
    expect(await store.recordEvent('github_webhook', 'd1', { a: 1 }, minutesAgo(20 * 1440))).toBe('new');
    expect(await store.recordEvent('github_webhook', 'd1', { a: 1 }, NOW)).toBe('duplicate');
    expect(await store.recordEvent('docs_sync', 'd1', {}, NOW)).toBe('new');
    await store.pruneEvents(minutesAgo(14 * 1440));
    expect(await store.recordEvent('github_webhook', 'd1', {}, NOW)).toBe('new');
  });
});

describe('metric days', () => {
  const day = (over: Partial<MetricDay> = {}): MetricDay => ({
    app: '6761530361', source: 'appstore_sales', metric: 'installs', day: '2026-11-20', value: 5, unit: 'count', ...over,
  });

  it('are stored and read back, numbers as numbers', async () => {
    await store.upsertMetricDays([day(), day({ source: 'apple_ads', metric: 'ad_spend', value: 9.37, unit: 'USD' })]);
    const rows = await store.loadMetricDays('2026-11-01');
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.metric === 'ad_spend')).toEqual(day({ source: 'apple_ads', metric: 'ad_spend', value: 9.37, unit: 'USD' }));
  });

  it('collecting the same day again replaces the value instead of adding a row', async () => {
    await store.upsertMetricDays([day()]);
    await store.upsertMetricDays([day({ value: 7 })]);
    expect(await store.loadMetricDays('2026-11-01')).toEqual([day({ value: 7 })]);
  });

  it('reads from the given day on', async () => {
    await store.upsertMetricDays([day({ day: '2026-10-31' }), day()]);
    expect((await store.loadMetricDays('2026-11-01')).map((r) => r.day)).toEqual(['2026-11-20']);
  });

  it('the same day twice in one batch is one row, the later value winning', async () => {
    await store.upsertMetricDays([day({ value: 1 }), day({ value: 2 })]);
    expect(await store.loadMetricDays('2026-11-01')).toEqual([day({ value: 2 })]);
  });

  it('an empty batch is fine', async () => {
    await store.upsertMetricDays([]);
    expect(await store.loadMetricDays('2026-01-01')).toEqual([]);
  });
});

describe('metric settings', () => {
  it('default to a $15 trial limit, numbers in the digest and no RevenueCat projects', async () => {
    expect(await store.getSettings()).toMatchObject({ metricsTrialCostLimit: 15, metricsInDigest: true, revenuecatProjects: {} });
  });

  it('can be changed', async () => {
    await store.patchSettings({ metricsTrialCostLimit: 12.5, metricsInDigest: false, revenuecatProjects: { p1: { name: 'Tenra', projectId: null } } });
    expect(await store.getSettings()).toMatchObject({
      metricsTrialCostLimit: 12.5,
      metricsInDigest: false,
      revenuecatProjects: { p1: { name: 'Tenra', projectId: null } },
    });
  });
});

describe('metric reads', () => {
  it('remember which days of a source were read, complete or still pending, and when', async () => {
    expect(await store.loadMetricReads('appstore_sales')).toEqual([]);
    await store.markMetricReads('appstore_sales', ['2026-11-23', '2026-11-22'], true, NOW);
    await store.markMetricReads('appstore_sales', ['2026-11-24'], false, NOW);
    await store.markMetricReads('appstore_sales', ['2026-11-22'], true, minutesAgo(-60));
    expect(await store.loadMetricReads('appstore_sales')).toEqual([
      { day: '2026-11-22', complete: true, readAt: minutesAgo(-60) },
      { day: '2026-11-23', complete: true, readAt: NOW },
      { day: '2026-11-24', complete: false, readAt: NOW },
    ]);
    expect(await store.loadMetricReads('revenuecat:abc')).toEqual([]);
  });

  it('an empty list is fine', async () => {
    await store.markMetricReads('apple_ads', [], true, NOW);
    expect(await store.loadMetricReads('apple_ads')).toEqual([]);
  });
});
