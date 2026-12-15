import { beforeEach, describe, expect, it } from 'vitest';
import { recompute, type Notifier } from '@/lib/recompute';
import { MessageGone } from '@/lib/telegram/client';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from './helpers/db';
import { NOW, minutesAgo, minutesFromNow, pr } from './helpers/factories';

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

/**
 * A request: Apple rejected version `version` of app `app`. Saved again with another version or
 * state, it changes the item's text or takes its cause away.
 */
async function rejected(o: { app?: string; version?: string; state?: string; at?: Date } = {}) {
  const app = o.app ?? '100';
  const repo = await store.ensureRepo('o/r', 'main', 'R');
  await store.saveApps([{ id: app, name: `App${app}`, bundleId: null, projectId: repo.projectId }], o.at ?? NOW);
  const v = { app, platform: 'IOS', buildNumber: null, buildUploadedAt: null };
  await store.saveAppReleases(
    app,
    [
      { ...v, id: `${app}-v1`, version: '1.0', state: 'READY_FOR_SALE', createdAt: minutesAgo(60 * 24 * 30) },
      { ...v, id: `${app}-v2`, version: o.version ?? '1.1', state: o.state ?? 'REJECTED', createdAt: minutesAgo(60) },
    ],
    [],
    o.at ?? NOW,
  );
}

/** A note: a new one-star review. */
async function badReview(id = 'rv') {
  await store.saveReviews(
    [{ id, app: '1', projectId: null, rating: 1, title: 'хвост', body: '', nickname: null, territory: null, createdAt: minutesAgo(60), status: 'new' }],
    NOW,
  );
}

describe('recompute', () => {
  it('a request becomes one item and one Telegram message', async () => {
    await rejected();
    const result = await go();
    expect(result).toEqual({ sent: 1, edited: 0, failed: 0 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ chatId: '42' });
    expect(notifier.sent[0]?.html).toContain('Apple отклонил R 1.1');
    const [item] = await store.loadItems();
    expect(item).toMatchObject({ key: 'release:100-v2:rejected', status: 'open', notifiedAt: NOW, telegramMessageId: 100 });
    expect(item?.notifiedText).toBe(notifier.sent[0]?.html);
  });

  it('says nothing about sessions, pull requests or builds: Claude Duet follows those', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    await store.upsertPr(pr({ number: 7, title: 'Забытый', checks: 'pending', mergeable: null, updatedAt: minutesAgo(5 * 1440) }));
    await store.upsertPr(pr({ number: 3, title: 'Зелёный' }));
    expect(await go()).toEqual({ sent: 0, edited: 0, failed: 0 });
    expect(await store.loadItems()).toEqual([]);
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
    await rejected();
    await go();
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 0, failed: 0 });
    expect(notifier.sent).toHaveLength(1);
  });

  it('a Telegram failure leaves the item un-notified, and a later run sends it exactly once', async () => {
    await rejected();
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
    await rejected();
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
    await rejected();
    await badReview();
    const original = notifier.send.bind(notifier);
    notifier.send = async (chatId, html) => {
      if (html.includes('Заметки')) throw new Error('Telegram 400: message is too long');
      return original(chatId, html);
    };
    const result = await go();
    expect(result).toMatchObject({ sent: 1, failed: 1 });
    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.html).toContain('Apple отклонил R 1.1');
    const items = await store.loadItems();
    expect(items.find((i) => i.level === 'request')?.notifiedAt).toEqual(NOW);
    expect(items.find((i) => i.level === 'note')?.notifiedAt).toBeNull();
  });

  it('one failing message does not stop the others', async () => {
    await rejected();
    await rejected({ app: '200' });
    let calls = 0;
    const original = notifier.send.bind(notifier);
    notifier.send = async (chatId, html) => {
      if (calls++ === 0) throw new Error('telegram 500');
      return original(chatId, html);
    };
    expect(await go()).toEqual({ sent: 1, edited: 0, failed: 1 });
  });

  it('an item claimed by another worker is not sent a second time', async () => {
    await rejected();
    await go();
    const [item] = await store.loadItems();
    // Simulate a sibling that took the claim but has not recorded the send yet.
    await store.patchItem(item?.id as string, { notifiedAt: null });
    expect(await store.claimNotify([item?.id as string], NOW)).toBe(true);
    expect(await go(minutesFromNow(1))).toMatchObject({ sent: 0 });
    expect(notifier.sent).toHaveLength(1);
  });

  it('when the cause goes away the item is resolved and nothing is sent', async () => {
    await rejected();
    await go();
    await rejected({ state: 'WAITING_FOR_REVIEW', at: minutesFromNow(1) });
    await go(minutesFromNow(1));
    expect(await store.loadItems()).toEqual([]);
    expect(notifier.sent).toHaveLength(1);
  });

  it('a changed text edits the message that was sent', async () => {
    await rejected();
    await go();
    await rejected({ version: '1.2' });
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 1, failed: 0 });
    expect(notifier.edits).toEqual([{ messageId: 100, html: expect.stringContaining('R 1.2') }]);
    expect(await go(minutesFromNow(2))).toMatchObject({ edited: 0 });
  });

  it('a message the owner deleted is let go after one try, not edited again every minute', async () => {
    await rejected();
    await go();
    notifier.gone = true;
    await rejected({ version: '1.2' });
    expect(await go(minutesFromNow(1))).toEqual({ sent: 0, edited: 0, failed: 0 });
    await rejected({ version: '1.3' });
    await go(minutesFromNow(2));
    await go(minutesFromNow(3));
    expect(notifier.editTries).toBe(1);
    expect(notifier.sent).toHaveLength(1);
  });

  it('a dismissed item stays quiet until its text changes', async () => {
    await rejected();
    await go();
    const [item] = await store.loadItems();
    await store.patchItem(item?.id as string, { status: 'dismissed', dismissedText: item?.text });
    await go(minutesFromNow(1));
    expect(notifier.sent).toHaveLength(1);
    await rejected({ version: '1.2' });
    await go(minutesFromNow(2));
    expect(notifier.sent).toHaveLength(2);
  });

  it('the morning digest is recorded even when there is nothing to send', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await go();
    expect(notifier.sent).toHaveLength(0);
    expect((await store.getSettings()).lastDigestAt).toEqual(NOW);
  });

  it('a digest carries the notes and marks them notified without a message of their own', async () => {
    await store.patchSettings({ lastDigestAt: minutesAgo(30 * 60) });
    await badReview();
    expect(await go()).toMatchObject({ sent: 1 });
    expect(notifier.sent[0]?.html).toContain('отзыв 1★: хвост');
    expect((await store.loadItems())[0]).toMatchObject({ notifiedAt: NOW, telegramMessageId: null });
    expect((await store.getSettings()).lastDigestAt).toEqual(NOW);
  });

  it('a failed digest is not recorded as done', async () => {
    const before = minutesAgo(30 * 60);
    await store.patchSettings({ lastDigestAt: before });
    await badReview();
    notifier.failing = true;
    await go();
    expect((await store.getSettings()).lastDigestAt).toEqual(before);
  });

  it('without a bound chat it still keeps the items current', async () => {
    await store.patchSettings({ telegramChatId: null });
    await rejected();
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

  it('a spike of errors is a request that goes to Telegram at once, and closes on a calm day', async () => {
    await store.patchSettings({ revenuecatProjects: { 'ph:7': { name: 'Tenra', projectId: null } } });
    const day = (d: string, value: number) => ({ app: 'ph:7', source: 'posthog' as const, metric: 'app_errors' as const, day: d, value, unit: 'count' });
    await store.upsertMetricDays([day('2026-11-20', 2), day('2026-11-24', 50)]);
    await go();
    const alarm = (await store.loadItems()).find((i) => i.kind === 'metrics_errors');
    expect(alarm).toMatchObject({ level: 'request', status: 'open', notifiedAt: NOW });
    expect(notifier.sent.at(-1)?.html).toContain('Всплеск ошибок вчера: 50');
    await go(new Date(NOW.getTime() + 86_400_000));
    expect((await store.loadItems()).some((i) => i.kind === 'metrics_errors' && i.status === 'open')).toBe(false);
  });

  it('on Friday evening the business of the week follows the weekly report', async () => {
    const friday = new Date('2026-11-27T13:30:00Z');
    await store.patchSettings({ lastDigestAt: friday, revenuecatProjects: { p1: { name: 'Tenra', projectId: null } } });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'revenue_net', day: '2026-11-25', value: 12, unit: 'USD' }]);
    expect(await go(friday)).toMatchObject({ sent: 2, failed: 0 });
    expect(notifier.sent[1]?.html).toContain('Бизнес за неделю');
    expect(notifier.sent[1]?.html).toContain('выручка $12');
  });

  it('the business of the week carries this week\'s Claude tips, not older ones', async () => {
    const friday = new Date('2026-11-27T13:30:00Z');
    const tips = [{ product: 'Tenra', tips: ['Ответить на отзывы'] }];
    await store.patchSettings({
      lastDigestAt: friday,
      revenuecatProjects: { p1: { name: 'Tenra', projectId: null } },
      promoAdvice: { at: friday, from: '2026-11-20', to: '2026-11-26', products: tips },
    });
    await store.upsertMetricDays([{ app: 'rc:p1', source: 'revenuecat', metric: 'revenue_net', day: '2026-11-25', value: 12, unit: 'USD' }]);
    await go(friday);
    expect(notifier.sent[1]?.html).toContain('Советы Claude: Tenra');
    expect(notifier.sent[1]?.html).toContain('Ответить на отзывы');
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
});
