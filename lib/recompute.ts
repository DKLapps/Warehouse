import { computeAttention, managerAlerts, metricsAlerts } from '@/lib/domain/attention';
import { buildBacklogView } from '@/lib/domain/backlog';
import { standardSummary } from '@/lib/domain/standard';
import { watchAlerts } from '@/lib/domain/watch';
import { reviewAlerts } from '@/lib/domain/feedback';
import { releaseAlerts } from '@/lib/domain/releases';
import { loadReleases } from '@/lib/api/releases';
import { formatWeek, isWeeklyDue } from '@/lib/domain/week';
import { loadWeek } from '@/lib/api/week';
import { addDays, digestLines, isoDay, ownerFromDocs, summarize, trialCostAlerts } from '@/lib/domain/metrics';
import { reconcileItems } from '@/lib/domain/items';
import { isDigestDue, planNotifications, type DigestSection } from '@/lib/domain/notify';
import { managerState } from '@/lib/api/manager';
import { observeLimit } from '@/lib/domain/queue';
import type { Store } from '@/lib/store/store';
import { MessageGone } from '@/lib/telegram/client';

export interface Notifier {
  send(chatId: string, html: string): Promise<{ messageId: number }>;
  edit(chatId: string, messageId: number, html: string): Promise<void>;
}

export interface RecomputeResult {
  sent: number;
  edited: number;
  failed: number;
}

/**
 * Brings the «Ждёт вас» items in line with the current state and tells Telegram what changed.
 * Runs after every incoming event and once a minute; safe to run concurrently with itself.
 */
export async function recompute(
  store: Store,
  deps: { now: Date; notifier: Notifier; baseUrl: string },
): Promise<RecomputeResult> {
  const { now, notifier, baseUrl } = deps;
  const result: RecomputeResult = { sent: 0, edited: 0, failed: 0 };

  const [snap, settings, before, history] = await Promise.all([
    store.loadSnapshot(now),
    store.getSettings(),
    store.loadItems(),
    store.loadJobHistory(now),
  ]);
  const [docs, docsState] = await Promise.all([store.listDocs({ bodies: false }).catch(() => null), store.listDocsState().catch(() => null)]);
  // The watchdog: work gone quiet. Without the docs it sees only the PRs.
  const view = buildBacklogView(snap.projects, snap.repos, docs ?? [], now);
  const watch = watchAlerts(
    {
      tasks: view.projects.flatMap((p) => p.tasks),
      prs: snap.prs,
      repos: snap.repos,
      standard: docs && docsState ? standardSummary(snap.projects, snap.repos, docsState, view) : null,
    },
    now,
  );
  // Metrics: the trial signal and the digest's numbers. Unreadable metrics never stop the rest.
  let numbers: string[] = [];
  let alerts: ReturnType<typeof metricsAlerts> = [];
  try {
    if (!docs) throw new Error('docs');
    const rows = await store.loadMetricDays(addDays(isoDay(now), -15));
    const owner = ownerFromDocs(snap.projects, snap.repos, docs, settings.revenuecatProjects);
    alerts = metricsAlerts(trialCostAlerts(summarize(rows, owner, 7, now), settings.metricsTrialCostLimit), settings.metricsTrialCostLimit, now);
    if (settings.metricsInDigest) numbers = digestLines(rows, owner, now);
  } catch {
    /* the board and Telegram go on without them */
  }
  const launches = await store.listLaunches(new Date(now.getTime() - 2 * 86_400_000)).catch(() => []);
  // Right after a deploy the reviews table may not exist yet.
  const reviews = await store.listReviews({ status: 'new' }).catch(() => []);
  const releases = releaseAlerts((await loadReleases(store, snap, now)).summaries, now);
  await store.applyItemChanges(
    reconcileItems(
      before,
      [...computeAttention(snap, now, settings), ...alerts, ...managerAlerts(launches, now), ...watch, ...reviewAlerts(reviews), ...releases],
      now,
    ),
    now,
  );

  const observed = observeLimit(snap.jobs, history, settings.observedMacosLimit, now);
  if (observed !== settings.observedMacosLimit) await store.patchSettings({ observedMacosLimit: observed });

  const chatId = settings.telegramChatId;
  if (chatId === null) return result;

  const sections: DigestSection[] = [{ title: 'Цифры за вчера', lines: numbers }];
  // The manager's part is worked out only for the morning digest: it reads the whole backlog.
  if (isDigestDue(now, settings)) sections.push({ title: 'Менеджер', lines: await managerLines(store, now, snap.projects) });
  const plan = planNotifications(await store.loadItems(), snap.projects, now, settings, baseUrl, sections);
  let digestDelivered = !plan.actions.some((a) => a.type === 'send' && a.digest);

  for (const action of plan.actions) {
    if (action.type === 'edit') {
      try {
        await notifier.edit(chatId, action.messageId, action.text);
        await store.markNotified([action.itemId], now, action.messageId, { [action.itemId]: action.text });
        result.edited++;
      } catch (err) {
        if (err instanceof MessageGone) {
          // The owner deleted it: keep the item, forget the message, so no tick edits it again.
          await store.markNotified([action.itemId], now, null, { [action.itemId]: action.text }).catch(() => {});
          continue;
        }
        result.failed++;
      }
      continue;
    }
    // A digest is taken as a whole first: two workers in the same minute must not both send it,
    // and one that carries only numbers has no items to claim.
    if (action.digest && !(await store.claimDigest(settings.lastDigestAt, now))) continue;
    if (!(await store.claimNotify(action.itemIds, now))) {
      if (action.digest) await store.patchSettings({ lastDigestAt: settings.lastDigestAt });
      continue;
    }
    const delivered = await deliver(action.itemIds, action.text, action.digest);
    if (delivered) {
      if (action.digest) digestDelivered = true;
      continue;
    }
    // Not sent: the morning digest is still due, the next run tries again.
    if (action.digest) await store.patchSettings({ lastDigestAt: settings.lastDigestAt }).catch(() => {});
    // A digest that Telegram refuses must not take the requests down with it.
    for (const single of action.fallback ?? []) {
      if (await store.claimNotify([single.itemId], now)) await deliver([single.itemId], single.text, false);
    }
  }

  /** Sends one message and records it. False only when Telegram did not take the message. */
  async function deliver(itemIds: string[], text: string, digest: boolean): Promise<boolean> {
    let messageId: number;
    try {
      ({ messageId } = await notifier.send(chatId as string, text));
    } catch {
      await store.releaseNotify(itemIds).catch(() => {});
      result.failed++;
      return false;
    }
    result.sent++;
    const texts = Object.fromEntries(itemIds.map((id) => [id, text]));
    // A digest is one message for many items; none of them owns it, so none can be edited later.
    const record = () => store.markNotified(itemIds, now, digest ? null : messageId, texts);
    // The message is out. If recording it fails, the claim stays: better a late record than a
    // second copy of the same message every minute.
    await record().catch(() => record().catch(() => {}));
    return true;
  }

  if (plan.digestDue && digestDelivered) await store.patchSettings({ lastDigestAt: now });

  // Friday evening: the week in one message. Taken first, given back if Telegram refuses it.
  if (isWeeklyDue(now, settings) && (await store.claimWeekly(settings.lastWeeklyAt, now).catch(() => false))) {
    try {
      await notifier.send(chatId, formatWeek(await loadWeek(store, now), baseUrl));
      result.sent++;
    } catch {
      await store.patchSettings({ lastWeeklyAt: settings.lastWeeklyAt }).catch(() => {});
      result.failed++;
    }
  }
  return result;
}

/** The digest's manager lines: what it started in the last day, and what it proposes now. */
async function managerLines(store: Store, now: Date, projects: { id: string; name: string }[]): Promise<string[]> {
  try {
    const { plan, mode } = await managerState(store, now);
    const nameOf = (projectId: string | null, repo: string) => projects.find((p) => p.id === projectId)?.name ?? repo;
    const lines = (await store.listLaunches(new Date(now.getTime() - 86_400_000)))
      .filter((l) => l.status === 'started' && l.startedAt && now.getTime() - l.startedAt.getTime() < 86_400_000)
      .map((l) => `Запущено: ${nameOf(l.projectId, l.repo)} — ${l.title}`);
    if (mode === 'propose') {
      for (const c of plan.candidates.filter((c) => !c.launch).slice(0, 3)) lines.push(`Предлагает: ${c.task.project} — ${c.task.title}`);
    }
    return lines;
  } catch {
    return [];
  }
}
