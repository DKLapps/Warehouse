import { beforeEach, describe, expect, it } from 'vitest';
import { recompute, type Notifier } from '@/lib/recompute';
import { MessageGone } from '@/lib/telegram/client';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from './helpers/db';
import { NOW, job, minutesAgo, minutesFromNow, pr, run, session } from './helpers/factories';

const BASE = 'https://warehouse.example';

class FakeNotifier implements Notifier {
  sent: { chatId: string; html: string }[] = [];
  edits: { messageId: number; html: string }[] = [];
  failing = false;
  gone = false;
  editTries = 0;
  private nextId = 100;
  async send(chatId: string, html: string) {
    if (this.failing) throw new Error('telegram 429: Too Many Requests');
    this.sent.push({ chatId, html });
    return { messageId: this.nextId++ };
  }
  async edit(_chatId: string, messageId: number, html: string) {
    this.editTries++;
    if (this.gone) throw new MessageGone();
    if (this.failing) throw new Error('telegram 500');
    this.edits.push({ messageId, html });
  }
}

let store: PgStore;
let notifier: FakeNotifier;
const go = (now = NOW) => recompute(store, { now, notifier, baseUrl: BASE });

beforeEach(async () => {
  ({ store } = await testStore());
  notifier = new FakeNotifier();
  // NOW is noon in Almaty; a digest already went out this morning.
  await store.patchSettings({ telegramChatId: '42', lastDigestAt: minutesAgo(240) });
});

const asking = (over = {}) =>
  session({ projectId: null, state: 'needs_owner', stateText: 'смержить PR #3', reportedAt: minutesAgo(1), ...over });

describe('recompute', () => {
  it('a session asking for the owner becomes one item and one Telegram message', async () => {
    const s = asking();
    await store.upsertSession(s);
    const result = await go();
    expect(result).toEqual({ sent: 1, edited: 0, failed: 0 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ chatId: '42' });
    expect(notifier.sent[0]?.html).toContain('смержить PR #3');
    const [item] = await store.loadItems();
    expect(item).toMatchObject({ key: `session:${s.id}`, status: 'open', notifiedAt: NOW, telegramMessageId: 100 });
    expect(item?.notifiedText).toBe(notifier.sent[0]?.html);
  });

  it('a PR nobody has touched for days becomes a note for the digest, not a message', async () => {
    await store.upsertPr(pr({ number: 7, title: 'Забытый', checks: 'pending', mergeable: null, updatedAt: minutesAgo(5 * 1440) }));
    expect(await go()).toEqual({ sent: 0, edited: 0, failed: 0 });
    const [item] = await store.loadItems();
    expect(item).toMatchObject({ key: 'watch:pr:o/r#7', kind: 'pr_stalled', level: 'note', status: 'open' });
  });

  it('a new one-star review is a note until the owner reads it', async () => {
    await store.saveReviews(
      [{ id: 'rv', app: '1', projectId: null, rating: 1, title: 'Вылетает', body: '', nickname: null, territory: null, createdAt: minutesAgo(60), status: 'new' }],
      NOW,
    );
    await go();
    expect((await store.loadItems()).find((i) => i.key === 'review:rv')).toMatchObject({ kind: 'review_low', level: 'note', text: 'отзыв 1★: Вылетает' });
    await store.setReviewStatus('rv', 'read');
    await go(minutesFromNow(1));
    expect((await store.loadItems()).some((i) => i.key === 'review:rv')).toBe(false);
  });

  it('a version Apple rejected waits for the owner; it goes once a new one is on its way', async () => {
    const repo = await store.ensureRepo('o/r', 'main', 'R');
    await store.saveApps([{ id: '100', name: 'App: Long Store Name', bundleId: null, projectId: repo!.projectId }], NOW);
    const v = { app: '100', platform: 'IOS', buildNumber: null, buildUploadedAt: null };
    await store.saveAppReleases(
      '100',
      [
        { ...v, id: 'v1', version: '1.0', state: 'READY_FOR_SALE', createdAt: minutesAgo(60 * 24 * 30) },
        { ...v, id: 'v2', version: '1.1', state: 'REJECTED', createdAt: minutesAgo(60) },
      ],
      [],
      NOW,
    );
    await go();
    expect((await store.loadItems()).find((i) => i.key === 'release:v2:rejected')).toMatchObject({ kind: 'release_rejected', level: 'request', text: 'Apple отклонил R 1.1' });
    await store.saveAppReleases('100', [{ ...v, id: 'v2', version: '1.1', state: 'WAITING_FOR_REVIEW', createdAt: minutesAgo(60) }], [], minutesFromNow(1));
    await go(minutesFromNow(2));
    expect((await store.loadItems()).some((i) => i.key === 'release:v2:rejected')).toBe(false);
  });

  it('running again with nothing changed sends nothing', async () => {
    await store.upsertSession(asking());
    await go();
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 0, failed: 0 });
    expect(notifier.sent).toHaveLength(1);
  });

  it('a Telegram failure leaves the item un-notified, and a later run sends it exactly once', async () => {
    await store.upsertSession(asking());
    notifier.failing = true;
    expect(await go()).toEqual({ sent: 0, edited: 0, failed: 1 });
    expect((await store.loadItems())[0]?.notifiedAt).toBeNull();
    notifier.failing = false;
    // The failed attempt released its claim, so the very next minute may retry.
    expect(await go(minutesFromNow(1))).toMatchObject({ sent: 1, failed: 0 });
    expect(await go(minutesFromNow(2))).toMatchObject({ sent: 0 });
    expect(notifier.sent).toHaveLength(1);
  });

  it('a message that was sent but could not be recorded is not sent again the next minute', async () => {
    await store.upsertSession(asking());
    const broken = Object.create(store) as PgStore;
    let failures = 0;
    broken.markNotified = async () => {
      failures++;
      throw new Error('db hiccup');
    };
    const first = await recompute(broken, { now: NOW, notifier, baseUrl: BASE });
    expect(first).toEqual({ sent: 1, edited: 0, failed: 0 });
    expect(failures).toBeGreaterThanOrEqual(1);
    // The claim is kept, so the healthy next minute does not repeat the message.
    await go(minutesFromNow(1));
    expect(notifier.sent).toHaveLength(1);
  });

  it('when the digest cannot be sent, the requests in it still go out on their own', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await store.upsertSession(asking());
    await store.upsertSession(session({ projectId: null, state: 'unknown', stateText: 'хвост', reportedAt: minutesAgo(3) }));
    const original = notifier.send.bind(notifier);
    notifier.send = async (chatId, html) => {
      if (html.includes('Заметки')) throw new Error('Telegram 400: message is too long');
      return original(chatId, html);
    };
    const result = await go();
    expect(result).toMatchObject({ sent: 1, failed: 1 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.html).toContain('смержить PR #3');
    const items = await store.loadItems();
    expect(items.find((i) => i.level === 'request')?.notifiedAt).toEqual(NOW);
    expect(items.find((i) => i.level === 'note')?.notifiedAt).toBeNull();
  });

  it('one failing message does not stop the others', async () => {
    await store.upsertSession(asking());
    await store.upsertSession(asking({ stateText: 'проверить сборку 78' }));
    let calls = 0;
    const original = notifier.send.bind(notifier);
    notifier.send = async (chatId, html) => {
      if (calls++ === 0) throw new Error('telegram 500');
      return original(chatId, html);
    };
    expect(await go()).toEqual({ sent: 1, edited: 0, failed: 1 });
  });

  it('an item claimed by another worker is not sent a second time', async () => {
    await store.upsertSession(asking());
    await go();
    const [item] = await store.loadItems();
    // Simulate a sibling that took the claim but has not recorded the send yet.
    await store.patchItem(item?.id as string, { notifiedAt: null });
    expect(await store.claimNotify([item?.id as string], NOW)).toBe(true);
    expect(await go(minutesFromNow(1))).toMatchObject({ sent: 0 });
    expect(notifier.sent).toHaveLength(1);
  });

  it('when the cause goes away the item is resolved and nothing is sent', async () => {
    const s = asking();
    await store.upsertSession(s);
    await go();
    await store.upsertSession({ id: s.id, state: 'done', stateText: 'смержено', reportedAt: NOW });
    await go(minutesFromNow(1));
    expect(await store.loadItems()).toEqual([]);
    expect(notifier.sent).toHaveLength(1);
  });

  it('a changed text edits the message that was sent', async () => {
    const s = asking();
    await store.upsertSession(s);
    await go();
    await store.upsertSession({ id: s.id, stateText: 'смержить PR #4', reportedAt: NOW });
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 1, failed: 0 });
    expect(notifier.edits).toEqual([{ messageId: 100, html: expect.stringContaining('смержить PR #4') }]);
    expect(await go(minutesFromNow(2))).toMatchObject({ edited: 0 });
  });

  it('a message the owner deleted is let go after one try, not edited again every minute', async () => {
    const s = asking();
    await store.upsertSession(s);
    await go();
    notifier.gone = true;
    await store.upsertSession({ id: s.id, stateText: 'смержить PR #4', reportedAt: NOW });
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 0, failed: 0 });
    await store.upsertSession({ id: s.id, stateText: 'смержить PR #5', reportedAt: NOW });
    await go(minutesFromNow(2));
    await go(minutesFromNow(3));
    expect(notifier.editTries).toBe(1);
    expect(notifier.sent).toHaveLength(1);
  });

  it('a dismissed item stays quiet until the session says something new', async () => {
    const s = asking();
    await store.upsertSession(s);
    await go();
    const [item] = await store.loadItems();
    await store.patchItem(item?.id as string, { status: 'dismissed', dismissedText: item?.text });
    await go(minutesFromNow(1));
    expect(notifier.sent).toHaveLength(1);
    await store.upsertSession({ id: s.id, stateText: 'а теперь проверить на телефоне', reportedAt: NOW });
    await go(minutesFromNow(2));
    expect(notifier.sent).toHaveLength(2);
  });

  it('a green PR waits 5 minutes before it reaches Telegram, and never does if it gets merged first', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    const p = pr({ number: 3, title: 'InfoTip' });
    await store.upsertPr(p);
    await go();
    expect(notifier.sent).toHaveLength(0);
    expect((await store.loadItems())[0]).toMatchObject({ kind: 'pr_ready', notifiedAt: null });
    await store.upsertPr({ ...p, state: 'merged' });
    await go(minutesFromNow(6));
    expect(notifier.sent).toHaveLength(0);
    expect(await store.loadItems()).toEqual([]);
  });

  it('the morning digest is recorded even when there is nothing to send', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await go();
    expect(notifier.sent).toHaveLength(0);
    expect((await store.getSettings()).lastDigestAt).toEqual(NOW);
  });

  it('a digest carries the notes and marks them notified without a message of their own', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await store.upsertSession(session({ projectId: null, state: 'unknown', stateText: 'хвост', reportedAt: minutesAgo(3) }));
    expect(await go()).toMatchObject({ sent: 1 });
    expect(notifier.sent[0]?.html).toContain('без статуса: хвост');
    expect((await store.loadItems())[0]).toMatchObject({ notifiedAt: NOW, telegramMessageId: null });
    expect((await store.getSettings()).lastDigestAt).toEqual(NOW);
  });

  it('a failed digest is not recorded as done', async () => {
    const before = minutesAgo(30 * 60);
    await store.patchSettings({ lastDigestAt: before });
    await store.upsertSession(session({ projectId: null, state: 'unknown', stateText: 'хвост', reportedAt: minutesAgo(3) }));
    notifier.failing = true;
    await go();
    expect((await store.getSettings()).lastDigestAt).toEqual(before);
  });

  it('without a bound chat it still keeps the items current', async () => {
    await store.patchSettings({ telegramChatId: null });
    await store.upsertSession(asking());
    expect(await go()).toEqual({ sent: 0, edited: 0, failed: 0 });
    expect(await store.loadItems()).toHaveLength(1);
  });

  it('the morning digest carries yesterday’s numbers, unless the owner turned them off', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'trials_new', day: '2026-11-24', value: 2, unit: 'count' }]);
    await store.patchSettings({ revenuecatProjects: { p1: { name: 'Без проекта', projectId: null } } });
    expect(await go()).toMatchObject({ sent: 1 });
    expect(notifier.sent[0]?.html).toContain('2 пробных');
    notifier.sent = [];
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60), metricsInDigest: false });
    await go();
    expect(notifier.sent).toHaveLength(0);
  });

  it('the morning digest carries the manager: what it launched and what it proposes', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await store.ensureRepo('dkicekeeper/Dalada', 'main', 'Dalada');
    await store.replaceRepoDocs(
      'dkicekeeper/Dalada',
      [{ repo: 'dkicekeeper/Dalada', path: 'docs/backlog/2026-11-26-paths.md', kind: 'task', id: '2026-11-26-paths', title: 'Пути', status: 'ready', fields: { status: 'ready', priority: 2, size: 's' }, body: '', blobSha: 'a' }],
      't1',
      NOW,
    );
    expect(await go()).toMatchObject({ sent: 1 });
    expect(notifier.sent[0]?.html).toContain('<b>Менеджер</b>');
    expect(notifier.sent[0]?.html).toContain('Предлагает: Dalada — Пути');
  });

  it('a launch that failed is a note', async () => {
    const [l] = await store.claimLaunches([], [{ repo: 'o/r', taskId: '2026-11-26-x', title: 'Икс', projectId: null }], minutesAgo(10));
    await store.markFailed(l!.id, 'create_session: denied', minutesAgo(9));
    await go();
    expect((await store.loadItems()).find((i) => i.kind === 'manager_failed')?.text).toContain('Икс');
  });

  it('two recomputes at once send the morning digest once, even when it carries only numbers', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60), revenuecatProjects: { p1: { name: 'Без проекта', projectId: null } } });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'trials_new', day: '2026-11-24', value: 2, unit: 'count' }]);
    await Promise.all([go(), go()]);
    expect(notifier.sent).toHaveLength(1);
  });

  it('a digest Telegram refuses is sent again on the next run', async () => {
    const before = minutesAgo(30 * 60);
    await store.patchSettings({ lastDigestAt: before, revenuecatProjects: { p1: { name: 'Без проекта', projectId: null } } });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'trials_new', day: '2026-11-24', value: 2, unit: 'count' }]);
    notifier.failing = true;
    await go();
    expect((await store.getSettings()).lastDigestAt).toEqual(before);
    notifier.failing = false;
    await go();
    expect(notifier.sent).toHaveLength(1);
  });

  it('a trial dearer than the limit over the week is a note, and goes when it is cheaper again', async () => {
    await store.ensureRepo('dkicekeeper/Tenra', 'main', 'Tenra');
    const tenra = { id: (await store.getRepo('dkicekeeper/Tenra'))!.projectId };
    await store.patchSettings({ revenuecatProjects: { p1: { name: 'Tenra', projectId: null } } });
    const rows = (spend: number) => [
      { app: 'rc:p1', source: 'revenuecat' as const, metric: 'trials_new' as const, day: '2026-11-20', value: 3, unit: 'count' },
      { app: 'rc:p1', source: 'revenuecat' as const, metric: 'trials_new' as const, day: '2026-11-21', value: 0, unit: 'count' },
      { app: '6761530361', source: 'apple_ads' as const, metric: 'ad_spend' as const, day: '2026-11-20', value: spend, unit: 'USD' },
    ];
    // Ads are matched to Tenra through RevenueCat here: both rows must reach the same product.
    await store.upsertMetricDays(rows(62).map((r) => (r.source === 'apple_ads' ? { ...r, app: 'rc:p1' } : r)));
    await go();
    const note = (await store.loadItems()).find((i) => i.kind === 'metrics_trial_cost');
    expect(note).toMatchObject({ level: 'note', status: 'open', projectId: tenra.id });
    expect(note?.text).toContain('$20,67');
    expect(note?.text).toContain('$15');
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'apple_ads', metric: 'ad_spend', day: '2026-11-20', value: 30, unit: 'USD' }]);
    await go();
    expect((await store.loadItems()).some((i) => i.kind === 'metrics_trial_cost' && i.status === 'open')).toBe(false);
  });

  it('on Friday evening sends the week once, and tries again next run if Telegram refuses it', async () => {
    const friday = new Date('2026-11-27T13:30:00Z'); // 18:30 in Almaty
    await store.patchSettings({ lastDigestAt: friday });
    await store.upsertPr(pr({ number: 12, title: 'Shipped', state: 'merged', updatedAt: new Date(friday.getTime() - 86_400_000) }));
    notifier.failing = true;
    expect(await go(friday)).toMatchObject({ sent: 0, failed: 1 });
    expect((await store.getSettings()).lastWeeklyAt).toBeNull();
    notifier.failing = false;
    const later = new Date(friday.getTime() + 60_000);
    expect(await go(later)).toMatchObject({ sent: 1 });
    expect(notifier.sent[0]?.html).toContain('Смержено PR: 1');
    expect((await store.getSettings()).lastWeeklyAt).toEqual(later);
    expect(await go(new Date(later.getTime() + 60_000))).toMatchObject({ sent: 0 });
  });

  it('learns the number of mac jobs that run while one waits', async () => {
    const live = { conclusion: null, completedAt: null };
    const r = run({ status: 'in_progress', ...live });
    await store.upsertRun(r);
    for (let i = 0; i < 3; i++) await store.upsertJob(job({ runId: r.id, status: 'in_progress', ...live }));
    await store.upsertJob(job({ runId: r.id, status: 'queued', startedAt: null, ...live }));
    await go();
    expect((await store.getSettings()).observedMacosLimit).toBe(3);
  });
});
