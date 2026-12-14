import { createHash } from 'node:crypto';
import { addDays, isoDay, type MetricDay, type MetricSource } from '@/lib/domain/metrics';
import type { Store } from '@/lib/store/store';
import { adsConfig, fetchAdsDays } from './apple-ads';
import { appStoreConfig, fetchSalesDay } from './appstore';
import { fetchPostHog, posthogConfig } from './posthog';
import { fetchRevenueCat, revenuecatKeys } from './revenuecat';

/** What the collector needs from the sources; null for a source without keys. */
export interface MetricClients {
  revenuecat: { keys: string[]; fetch: (key: string, from: string, to: string) => ReturnType<typeof fetchRevenueCat> } | null;
  appstore: { fetchDay: (day: string) => Promise<MetricDay[] | 'not_yet'> } | null;
  ads: { fetch: (from: string, to: string) => Promise<MetricDay[]> } | null;
  posthog: { fetch: (from: string, to: string) => ReturnType<typeof fetchPostHog> } | null;
}

/** The clients the environment has keys for. */
export function metricClients(env: Record<string, string | undefined> = process.env): MetricClients {
  const keys = revenuecatKeys(env);
  const asc = appStoreConfig(env);
  const ads = adsConfig(env);
  const ph = posthogConfig(env);
  return {
    revenuecat: keys.length > 0 ? { keys, fetch: (key, from, to) => fetchRevenueCat(key, from, to) } : null,
    appstore: asc ? { fetchDay: (day) => fetchSalesDay(asc, day) } : null,
    ads: ads ? { fetch: (from, to) => fetchAdsDays(ads, from, to) } : null,
    posthog: ph ? { fetch: (from, to) => fetchPostHog(ph, from, to) } : null,
  };
}

const HOUR = 3_600_000;
/** A failed source is tried again an hour later. */
const RETRY_MS = HOUR;
/** A day Apple has not published yet is asked again this much later. */
const PENDING_MS = 3 * HOUR;
const BACKFILL_DAYS = 180;
/** Every daily collection reads this many days again: RevenueCat and Apple Ads settle them late. */
const RECENT_DAYS = 7;
/** Sales reports come one day per request; a tick asks for at most this many. */
const SALES_PER_TICK = 15;

/** The error for `sources.note`. A JSON parse error quotes the start of the reply: it is named, never quoted. */
const message = (err: unknown) =>
  err instanceof SyntaxError ? 'reply is not JSON' : (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** Where the days a RevenueCat key has read are kept: per key, so a new or failing key backfills alone. */
const rcReadKey = (key: string) => `revenuecat:${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;

/**
 * Runs from the tick. RevenueCat and Apple Ads are read once per UTC day (just after midnight, in
 * time for the morning digest): the last 7 days again, and every day of the last 180 not read yet,
 * which is the first collection, a gap after an outage, a new key. Sales come one report per day,
 * newest first, 15 a tick, each day once; a day Apple has not published is asked again 3 hours later.
 * One source failing never stops the others, and is tried again an hour later. The result holds
 * statuses only: the tick's answer must not carry numbers.
 */
export async function collectMetrics(store: Store, now: Date, clients: MetricClients): Promise<Record<MetricSource, string>> {
  const sources = await store.getSources();
  const today = isoDay(now);
  const yesterday = addDays(today, -1);
  const oldest = addDays(yesterday, -(BACKFILL_DAYS - 1));
  const recentFrom = addDays(yesterday, -(RECENT_DAYS - 1));

  const backingOff = (s: MetricSource) => {
    const h = sources.find((x) => x.source === s);
    const err = h?.lastErrorAt?.getTime() ?? 0;
    return err > (h?.lastOkAt?.getTime() ?? 0) && now.getTime() - err < RETRY_MS;
  };

  /** The window a source should read now, or null when it has read today and misses nothing. */
  async function window(readKey: string): Promise<{ from: string; to: string } | null> {
    const reads = await store.loadMetricReads(readKey);
    const complete = new Set(reads.filter((r) => r.complete).map((r) => r.day));
    let firstMissing: string | null = null;
    for (let d = oldest; d <= yesterday; d = addDays(d, 1)) {
      if (!complete.has(d)) {
        firstMissing = d;
        break;
      }
    }
    const readToday = reads.some((r) => r.complete && isoDay(r.readAt) === today);
    if (readToday && firstMissing === null) return null;
    return { from: firstMissing !== null && firstMissing < recentFrom ? firstMissing : recentFrom, to: yesterday };
  }

  const daysOf = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  };

  const finish = async (source: MetricSource, errors: string[], worked: boolean): Promise<string> => {
    if (errors.length > 0) {
      const note = errors.join('; ').slice(0, 300);
      await store.touchSource(source, now, false, note).catch(() => {});
      return note;
    }
    if (!worked) return 'skipped';
    await store.touchSource(source, now, true);
    return 'ok';
  };

  const out = {} as Record<MetricSource, string>;

  // RevenueCat: a key per project, each with its own record of what it has read.
  if (!clients.revenuecat) out.revenuecat = 'not configured';
  else if (backingOff('revenuecat')) out.revenuecat = 'skipped';
  else {
    const rc = clients.revenuecat;
    const errors: string[] = [];
    let worked = false;
    const projects = { ...(await store.getSettings()).revenuecatProjects };
    let named = false;
    for (const key of rc.keys) {
      const readKey = rcReadKey(key);
      try {
        const w = await window(readKey);
        if (!w) continue;
        const got = await rc.fetch(key, w.from, w.to);
        await store.upsertMetricDays(got.flatMap((g) => g.days));
        await store.markMetricReads(readKey, daysOf(w.from, w.to), true, now);
        worked = true;
        for (const { project } of got) {
          const known = projects[project.id];
          if (!known || known.name !== project.name) {
            projects[project.id] = { name: project.name, projectId: known?.projectId ?? null };
            named = true;
          }
        }
      } catch (err) {
        errors.push(message(err));
      }
    }
    if (named) await store.patchSettings({ revenuecatProjects: projects }).catch(() => {});
    out.revenuecat = await finish('revenuecat', errors, worked);
  }

  out.appstore_sales = clients.appstore ? await collectSales(clients.appstore) : 'not configured';

  if (!clients.ads) out.apple_ads = 'not configured';
  else if (backingOff('apple_ads')) out.apple_ads = 'skipped';
  else {
    const errors: string[] = [];
    let worked = false;
    try {
      const w = await window('apple_ads');
      if (w) {
        await store.upsertMetricDays(await clients.ads.fetch(w.from, w.to));
        await store.markMetricReads('apple_ads', daysOf(w.from, w.to), true, now);
        worked = true;
      }
    } catch (err) {
      errors.push(message(err));
    }
    out.apple_ads = await finish('apple_ads', errors, worked);
  }

  // PostHog: every project the key sees; its name is kept next to RevenueCat's, as `ph:<id>`.
  if (!clients.posthog) out.posthog = 'not configured';
  else if (backingOff('posthog')) out.posthog = 'skipped';
  else {
    const errors: string[] = [];
    let worked = false;
    try {
      const w = await window('posthog');
      if (w) {
        const got = await clients.posthog.fetch(w.from, w.to);
        await store.upsertMetricDays(got.flatMap((g) => g.days));
        await store.markMetricReads('posthog', daysOf(w.from, w.to), true, now);
        worked = true;
        const projects = { ...(await store.getSettings()).revenuecatProjects };
        let named = false;
        for (const { project } of got) {
          const key = `ph:${project.id}`;
          const known = projects[key];
          if (!known || known.name !== project.name) {
            projects[key] = { name: project.name, projectId: known?.projectId ?? null };
            named = true;
          }
        }
        if (named) await store.patchSettings({ revenuecatProjects: projects }).catch(() => {});
      }
    } catch (err) {
      errors.push(message(err));
    }
    out.posthog = await finish('posthog', errors, worked);
  }

  return out;

  async function collectSales(client: NonNullable<MetricClients['appstore']>): Promise<string> {
    const source = 'appstore_sales';
    if (backingOff(source)) return 'skipped';
    const reads = new Map((await store.loadMetricReads(source)).map((r) => [r.day, r]));
    const wanted: string[] = [];
    for (let d = yesterday; d >= oldest && wanted.length < SALES_PER_TICK; d = addDays(d, -1)) {
      const r = reads.get(d);
      if (r?.complete || (r && now.getTime() - r.readAt.getTime() < PENDING_MS)) continue;
      wanted.push(d);
    }
    if (wanted.length === 0) return 'skipped';
    // Apple publishes a day the next morning in California: the last two days may simply be late.
    const late = addDays(yesterday, -1);
    try {
      for (const d of wanted) {
        const got = await client.fetchDay(d);
        if (got === 'not_yet') {
          // An older day with no report had no sales; a recent one is asked again later.
          await store.markMetricReads(source, [d], d < late, now);
        } else {
          await store.upsertMetricDays(got);
          await store.markMetricReads(source, [d], true, now);
        }
      }
    } catch (err) {
      return finish(source, [message(err)], true);
    }
    return finish(source, [], true);
  }
}
