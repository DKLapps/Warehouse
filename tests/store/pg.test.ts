import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DesiredItem } from '@/lib/domain/attention';
import { DEFAULT_SETTINGS } from '@/lib/domain/types';
import type { MetricDay } from '@/lib/domain/metrics';
import { PgStore, type Sql } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, job, minutesAgo, minutesFromNow, pr, run, session } from '../helpers/factories';

let store: PgStore;
let sql: Sql;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ store, sql, close } = await testStore());
});
afterEach(() => close());

const desired = (over: Partial<DesiredItem> = {}): DesiredItem => ({
  key: 'pr:o/r#3',
  kind: 'pr_ready',
  level: 'request',
  projectId: null,
  text: 'PR #3 — готов к мержу',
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
    await store.patchSettings({ macosLimit: 3, quietStart: '22:00', telegramLinkCode: code, lastDigestAt: NOW });
    expect(await store.getSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      macosLimit: 3,
      quietStart: '22:00',
      telegramLinkCode: code,
      lastDigestAt: NOW,
    });
    await store.patchSettings({ telegramLinkCode: null });
    expect((await store.getSettings()).telegramLinkCode).toBeNull();
    expect((await store.getSettings()).macosLimit).toBe(3);
  });
});

describe('repos and projects', () => {
  it('a new repository gets a project of the given name; a known one keeps its project', async () => {
    const first = await store.ensureRepo('o/AutoParts4x4', 'main', 'Baja.kz');
    const again = await store.ensureRepo('o/AutoParts4x4', 'master', 'ignored');
    expect(again.projectId).toBe(first.projectId);
    expect(again.defaultBranch).toBe('master');
    const snap = await store.loadSnapshot(NOW);
    expect(snap.projects).toEqual([{ id: first.projectId, name: 'Baja.kz' }]);
    expect(snap.repos).toEqual([{ fullName: 'o/AutoParts4x4', projectId: first.projectId, defaultBranch: 'master' }]);
  });

  it('moving a repository into another project drops the project left empty', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    const assets = await store.ensureRepo('o/tenra-assets', 'main', 'tenra-assets');
    await store.moveRepo('o/tenra-assets', tenra.projectId);
    await store.renameProject(tenra.projectId, 'Tenra!');
    const snap = await store.loadSnapshot(NOW);
    expect(snap.projects).toEqual([{ id: tenra.projectId, name: 'Tenra!' }]);
    expect(snap.repos.map((r) => r.projectId)).toEqual([tenra.projectId, tenra.projectId]);
    expect(assets.projectId).not.toBe(tenra.projectId);
  });
});

describe('sessions', () => {
  it('round-trips a full session', async () => {
    const s = session({
      projectId: null,
      state: 'needs_owner',
      stateText: 'смержить',
      reconcile: { bucket: 'blocked', unread: true, summary: 'x', updatedAt: minutesAgo(3) },
    });
    await store.upsertSession(s);
    expect(await store.getSession(s.id)).toEqual(s);
  });

  it('a partial update touches only the fields it names', async () => {
    const s = session({ projectId: null, state: 'working', stateText: 'жду CI', title: null });
    await store.upsertSession(s);
    await store.upsertSession({ id: s.id, title: 'Tenra Маркетинг', archived: true });
    expect(await store.getSession(s.id)).toEqual({ ...s, title: 'Tenra Маркетинг', archived: true });
  });

  it('a session first seen through a partial update gets safe defaults', async () => {
    await store.upsertSession({ id: 'session_new', title: 'Otbasy' });
    expect(await store.getSession('session_new')).toEqual({
      id: 'session_new',
      projectId: null,
      repo: null,
      branch: null,
      title: 'Otbasy',
      state: 'unknown',
      stateText: '',
      reportedAt: null,
      archived: false,
      reconcile: null,
    });
  });

  it('the snapshot leaves out archived sessions unless they are blocked', async () => {
    const live = session({ projectId: null });
    const archived = session({ projectId: null, archived: true });
    const blocked = session({
      projectId: null,
      archived: true,
      reconcile: { bucket: 'blocked', unread: false, summary: null, updatedAt: minutesAgo(3) },
    });
    for (const s of [live, archived, blocked]) await store.upsertSession(s);
    const ids = (await store.loadSnapshot(NOW)).sessions.map((s) => s.id).sort();
    expect(ids).toEqual([live.id, blocked.id].sort());
  });

  it('the snapshot drops sessions quiet for over 30 days unless they still need the owner', async () => {
    const old = session({ projectId: null, state: 'done', reportedAt: minutesAgo(31 * 1440) });
    const oldAsk = session({ projectId: null, state: 'needs_owner', reportedAt: minutesAgo(31 * 1440) });
    for (const s of [old, oldAsk]) await store.upsertSession(s);
    expect((await store.loadSnapshot(NOW)).sessions.map((s) => s.id)).toEqual([oldAsk.id]);
  });
});

describe('pull requests, runs and jobs', () => {
  it('round-trip and are found by branch and head', async () => {
    const p = pr({ number: 3, mergeable: null, sessionId: 'session_a' });
    const r = run({ headSha: p.headSha });
    const j = job({ runId: r.id, labels: ['xcode-27', 'self-hosted'] });
    await store.upsertPr(p);
    await store.upsertRun(r);
    await store.upsertJob(j);
    expect(await store.getPr('o/r', 3)).toEqual(p);
    expect(await store.getRun(r.id)).toEqual(r);
    expect(await store.getJob(j.id)).toEqual(j);
    expect(await store.findOpenPr('o/r', p.branch)).toEqual(p);
    expect(await store.listOpenPrsByHead('o/r', p.headSha)).toEqual([p]);
    expect(await store.listRunsByHead('o/r', p.headSha)).toEqual([r]);
    expect(await store.getPr('o/r', 999)).toBeNull();
  });

  it('two writers of one PR keep each other\'s fields: a patch touches only its own', async () => {
    const p = pr({ number: 7, checks: 'pending', sessionId: null });
    await store.upsertPr(p);
    // Both writers read the row before either wrote: each holds the stale copy.
    await store.patchPr('o/r', 7, { checks: 'success' });
    await store.patchPr('o/r', 7, { sessionId: 'session_abc' });
    expect(await store.getPr('o/r', 7)).toMatchObject({ checks: 'success', sessionId: 'session_abc', title: p.title });
  });

  it('a full description without a session keeps the session found meanwhile', async () => {
    const p = pr({ number: 8, sessionId: null });
    await store.upsertPr(p);
    await store.patchPr('o/r', 8, { sessionId: 'session_abc' });
    await store.upsertPr({ ...p, title: 'renamed' });
    expect(await store.getPr('o/r', 8)).toMatchObject({ title: 'renamed', sessionId: 'session_abc' });
  });

  it('upsert overwrites', async () => {
    const p = pr({ number: 3 });
    await store.upsertPr(p);
    await store.upsertPr({ ...p, state: 'merged', checks: 'failure' });
    expect(await store.getPr('o/r', 3)).toMatchObject({ state: 'merged', checks: 'failure' });
    expect(await store.findOpenPr('o/r', p.branch)).toBeNull();
  });

  it('the snapshot holds open PRs, live runs and jobs, the last day of runs, and the latest decisive default-branch push run of each workflow, however old', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    const open = pr({ number: 1 });
    const merged = pr({ number: 2, state: 'merged' });
    const liveOld = run({ status: 'queued', conclusion: null, completedAt: null, createdAt: minutesAgo(3 * 1440) });
    const recent = run({ createdAt: minutesAgo(600) });
    const oldBranch = run({ createdAt: minutesAgo(3 * 1440) });
    const oldMain = run({ branch: 'main', conclusion: 'failure', createdAt: minutesAgo(3 * 1440) });
    const ancientMain = run({ branch: 'main', createdAt: minutesAgo(20 * 1440) });
    // Red for three weeks and still the latest decisive run of its workflow: it stays on the board.
    const stillRed = run({ branch: 'main', workflow: 'Deploy', conclusion: 'failure', createdAt: minutesAgo(21 * 1440), completedAt: minutesAgo(21 * 1440 - 20) });
    const cancelledAfter = run({ branch: 'main', workflow: 'Deploy', conclusion: 'cancelled', createdAt: minutesAgo(19 * 1440), completedAt: minutesAgo(19 * 1440 - 5) });
    // A workflow that has not run for 40 days was deleted: its last red is not shown.
    const deletedRed = run({ branch: 'main', workflow: 'Old', conclusion: 'failure', createdAt: minutesAgo(40 * 1440), completedAt: minutesAgo(40 * 1440 - 20) });
    const liveJob = job({ status: 'in_progress', conclusion: null, completedAt: null });
    const doneJob = job();
    for (const p of [open, merged]) await store.upsertPr(p);
    for (const r of [liveOld, recent, oldBranch, oldMain, ancientMain, stillRed, cancelledAfter, deletedRed]) await store.upsertRun(r);
    for (const j of [liveJob, doneJob]) await store.upsertJob(j);
    const snap = await store.loadSnapshot(NOW);
    expect(snap.prs.map((p) => p.number)).toEqual([1]);
    expect(snap.runs.map((r) => r.id).sort()).toEqual([liveOld.id, recent.id, oldMain.id, stillRed.id].sort());
    expect(snap.jobs.map((j) => j.id)).toEqual([liveJob.id]);
  });

  it('job history is the finished macOS jobs of the last 14 days', async () => {
    const recent = job({ completedAt: minutesAgo(1440) });
    const xcode = job({ labels: ['Xcode-27'], completedAt: minutesAgo(60) });
    const linux = job({ labels: ['ubuntu-latest'], completedAt: minutesAgo(60) });
    const old = job({ completedAt: minutesAgo(15 * 1440) });
    const live = job({ status: 'in_progress', conclusion: null, completedAt: null });
    for (const j of [recent, xcode, linux, old, live]) await store.upsertJob(j);
    expect((await store.loadJobHistory(NOW)).map((j) => j.id).sort()).toEqual([recent.id, xcode.id].sort());
  });

  it('job history is read from the database at most once in five minutes, except after this store wrote a job', async () => {
    const ids = async (at: Date) => (await store.loadJobHistory(at)).map((j) => j.id).sort();
    const other = new PgStore(sql); // another server instance, writing through its own store
    const first = job({ completedAt: minutesAgo(60) });
    await store.upsertJob(first);
    expect(await ids(NOW)).toEqual([first.id]);

    const elsewhere = job({ completedAt: minutesAgo(30) });
    await other.upsertJob(elsewhere);
    expect(await ids(minutesFromNow(4))).toEqual([first.id]);

    const here = job({ completedAt: minutesAgo(10) });
    await store.upsertJob(here);
    expect(await ids(minutesFromNow(4))).toEqual([first.id, elsewhere.id, here.id].sort());

    const later = job({ completedAt: minutesAgo(5) });
    await other.upsertJob(later);
    expect(await ids(minutesFromNow(10))).toEqual([first.id, elsewhere.id, here.id, later.id].sort());
  });

  it('cached job history still drops what left the 14 days', async () => {
    const old = job({ completedAt: minutesAgo(14 * 1440 - 2) });
    await store.upsertJob(old);
    expect((await store.loadJobHistory(NOW)).map((j) => j.id)).toEqual([old.id]);
    expect(await store.loadJobHistory(minutesFromNow(3))).toEqual([]);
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
    await store.patchItem(id, { status: 'dismissed', dismissedText: 'PR #3 — готов к мержу' });
    expect(await store.getItem(id)).toMatchObject({ status: 'dismissed', dismissedText: 'PR #3 — готов к мержу' });
    await store.applyItemChanges({ insert: [], update: [{ id, patch: { status: 'resolved', resolvedAt: NOW } }] }, NOW);
    expect(await store.loadItems()).toEqual([]);
    expect(await store.getItem(id)).toMatchObject({ status: 'resolved', resolvedAt: NOW });
  });

  it('inserting a key that is already live is ignored, not an error', async () => {
    await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
    await store.applyItemChanges({ insert: [desired({ text: 'другой текст' })], update: [] }, NOW);
    const items = await store.loadItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe('PR #3 — готов к мержу');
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
    expect(await store.recordEvent('session_hook', 'd1', {}, NOW)).toBe('new');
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

describe('manager launches', () => {
  const t = (taskId = '2026-11-26-a') => ({ repo: 'o/r', taskId, title: 'Задача', projectId: null });

  it('approving a task makes one approved launch; approving it again says it is taken', async () => {
    expect(await store.approveLaunch(t(), NOW)).toBe('ok');
    expect(await store.approveLaunch(t(), NOW)).toBe('taken');
    expect(await store.listLaunches(minutesAgo(60))).toMatchObject([{ repo: 'o/r', taskId: '2026-11-26-a', status: 'approved' }]);
  });

  it('claiming takes the approved ones and new ones, once', async () => {
    await store.approveLaunch(t('2026-11-26-a'), NOW);
    const [approved] = await store.listLaunches(minutesAgo(60));
    const got = await store.claimLaunches([approved!.id], [t('2026-11-26-b')], NOW);
    expect(got.map((l) => [l.taskId, l.status])).toEqual([
      ['2026-11-26-a', 'claimed'],
      ['2026-11-26-b', 'claimed'],
    ]);
    expect(await store.claimLaunches([approved!.id], [t('2026-11-26-b')], NOW)).toEqual([]);
  });

  it('two claims at once of the same task take it once', async () => {
    const [a, b] = await Promise.all([store.claimLaunches([], [t()], NOW), store.claimLaunches([], [t()], NOW)]);
    expect(a!.length + b!.length).toBe(1);
  });

  it('a claim lost for an hour gives way to a new one, and is marked failed', async () => {
    await store.claimLaunches([], [t()], minutesAgo(90));
    const got = await store.claimLaunches([], [t()], NOW);
    expect(got).toHaveLength(1);
    const all = await store.listLaunches(minutesAgo(200));
    expect(all.map((l) => l.status).sort()).toEqual(['claimed', 'failed']);
  });

  it('started and failed only from claimed; release frees the task', async () => {
    const [l] = await store.claimLaunches([], [t()], NOW);
    expect(await store.markStarted(l!.id, 'session_x', NOW)).toBe(true);
    expect(await store.markStarted(l!.id, 'session_y', NOW)).toBe(false);
    expect(await store.markFailed(l!.id, 'boom', NOW)).toBe(false);
    expect((await store.listLaunches(minutesAgo(60)))[0]).toMatchObject({ status: 'started', sessionId: 'session_x', startedAt: NOW });
    expect(await store.releaseLaunch(l!.id, NOW)).toBe(true);
    expect(await store.approveLaunch(t(), NOW)).toBe('ok');
  });

  it('a claim lost for an hour does not block approving the task again', async () => {
    await store.approveLaunch(t(), minutesAgo(180));
    const [approved] = await store.listLaunches(minutesAgo(200));
    await store.claimLaunches([approved!.id], [], minutesAgo(170));
    expect(await store.approveLaunch(t(), NOW)).toBe('ok');
    expect((await store.listLaunches(minutesAgo(200))).map((l) => l.status).sort()).toEqual(['approved', 'failed']);
  });

  it('the owner starts a task: a started launch with no session, once; an approved one becomes it', async () => {
    expect(await store.startByOwner(t('2026-11-26-a'), NOW)).toBe('ok');
    expect(await store.startByOwner(t('2026-11-26-a'), NOW)).toBe('taken');
    expect((await store.listLaunches(minutesAgo(60)))[0]).toMatchObject({ status: 'started', sessionId: null, claimedAt: null, startedAt: NOW });
    await store.approveLaunch(t('2026-11-26-b'), NOW);
    expect(await store.startByOwner(t('2026-11-26-b'), NOW)).toBe('ok');
    expect((await store.listLaunches(minutesAgo(60))).filter((l) => l.taskId === '2026-11-26-b').map((l) => l.status)).toEqual(['started']);
  });

  it('putting a task off is remembered', async () => {
    await store.dismissLaunch(t(), NOW);
    expect((await store.listLaunches(minutesAgo(60)))[0]).toMatchObject({ status: 'dismissed' });
  });

  it('old finished launches drop out of the list, live ones of any age stay', async () => {
    const [old] = await store.claimLaunches([], [t('2026-10-01-old')], minutesAgo(40 * 1440));
    await store.markStarted(old!.id, 'session_old', minutesAgo(40 * 1440));
    await store.dismissLaunch(t('2026-10-02-gone'), minutesAgo(40 * 1440));
    expect((await store.listLaunches(minutesAgo(30 * 1440))).map((l) => l.taskId)).toEqual(['2026-10-01-old']);
  });
});

describe('manager settings', () => {
  it('default to proposing, 2 a day, 2 at once, and can be changed', async () => {
    expect(await store.getSettings()).toMatchObject({ managerMode: 'propose', managerDailyLimit: 2, managerConcurrentLimit: 2 });
    await store.patchSettings({ managerMode: 'auto', managerDailyLimit: 3, managerConcurrentLimit: 1 });
    expect(await store.getSettings()).toMatchObject({ managerMode: 'auto', managerDailyLimit: 3, managerConcurrentLimit: 1 });
  });
});
