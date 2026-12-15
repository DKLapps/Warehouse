import { drainBuffered } from '@/lib/api/github-webhook';
import { verifyBearer } from '@/lib/auth/bearer';
import type { GithubApp } from '@/lib/github/app';
import { collectMetrics, type MetricClients } from '@/lib/metrics/collect';
import { collectReleases, type ReleasesClient } from '@/lib/metrics/releases';
import { collectRatings, type LookupRatings } from '@/lib/metrics/ratings';
import { collectReviews, type FetchReviews } from '@/lib/metrics/reviews';
import type { RecomputeResult } from '@/lib/recompute';
import { collectAdvice, type AskAdvice } from './advice';
import type { Store } from '@/lib/store/store';

export interface TickDeps {
  store: Store;
  now: Date;
  token: string;
  /**
   * Which scheduled clock this caller is. Recorded as a source once it is let in, so the settings
   * page shows whether each clock actually arrives with its secret.
   */
  clock?: 'vercel_cron' | 'actions_schedule';
  github: GithubApp | null;
  recompute: () => Promise<RecomputeResult>;
  /** Brings the database schema up to date; returns the migrations it applied. */
  migrate: () => Promise<string[]>;
  /** Clients of the metric sources whose keys are set; absent, metrics are not collected. */
  metrics?: MetricClients;
  /** App Store reviews, when the App Store Connect key is set; absent, reviews are not read. */
  reviews?: FetchReviews;
  /** App Store versions and TestFlight builds, with the same key; absent, releases are not read. */
  releases?: ReleasesClient;
  /** App ratings per country from Apple's public lookup (no key); absent, ratings are not read. */
  ratings?: LookupRatings;
  /**
   * Claude's weekly tips, when ANTHROPIC_API_KEY is set. Only the Vercel cron passes it: the call
   * takes a minute or two, which only that route has room for.
   */
  advise?: AskAdvice;
}

const MINUTE = 60_000;
/** Just under the hourly schedule, so a tick that comes a little early still re-reads. */
const RESYNC_EVERY_MIN = 55;
const DOCS_EVERY_MIN = 55;
const EVENTS_KEPT_DAYS = 14;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Called once an hour. Recomputes every time (notifications, the morning digest, the weekly report)
 * and re-reads GitHub, which is what repairs any webhook that never arrived. Rare on purpose: every
 * tick wakes the database, and a database that sleeps costs nothing.
 */
export async function handleTick(req: Request, deps: TickDeps): Promise<Response> {
  if (!verifyBearer(req, deps.token)) return new Response(null, { status: 401 });
  const res = await runTick(deps);
  if (deps.clock) await deps.store.touchSource(deps.clock, deps.now, true).catch(() => {});
  return res;
}

const HEARTBEAT_EVERY_MS = 60 * MINUTE;
/** Between ticks, the buffer is drained on ordinary traffic, but not on every request of a page. */
const DRAIN_EVERY_MS = 2 * MINUTE;

/** Writes what waits in GitHub's delivery log; a failure is recorded, never thrown. */
async function drain(deps: Omit<TickDeps, 'token'>, github: GithubApp): Promise<string> {
  try {
    return `${await drainBuffered({ store: deps.store, github, now: deps.now })}`;
  } catch (err) {
    await deps.store.touchSource('github_drain', deps.now, false, message(err).slice(0, 300)).catch(() => {});
    return message(err);
  }
}

/**
 * The tick that rides on ordinary traffic. GitHub's schedule is the intended clock, but it starts
 * late and skips beats, so every webhook and open page also offers the service a chance to tick —
 * taken at most once an hour. Never throws: it runs after someone else's request.
 */
export async function tickIfDue(deps: Omit<TickDeps, 'token'>): Promise<boolean> {
  try {
    const sources = await deps.store.getSources();
    const beat = sources.find((s) => s.source === 'heartbeat');
    if (beat?.lastOkAt && deps.now.getTime() - beat.lastOkAt.getTime() < HEARTBEAT_EVERY_MS) {
      // No tick due: still write what waits in GitHub's log, since this request woke the database anyway.
      const last = sources.find((s) => s.source === 'github_drain');
      const lastAttempt = Math.max(last?.lastOkAt?.getTime() ?? 0, last?.lastErrorAt?.getTime() ?? 0);
      if (deps.github && deps.now.getTime() - lastAttempt >= DRAIN_EVERY_MS) await drain(deps, deps.github);
      return false;
    }
    await runTick(deps);
    return true;
  } catch {
    return false;
  }
}

async function runTick(deps: Omit<TickDeps, 'token'>): Promise<Response> {
  const { store, now } = deps;
  const out: {
    migrated?: string[];
    buffer?: string;
    docs?: string;
    resync: string;
    recompute: RecomputeResult | string;
    metrics: Record<string, string> | string;
    reviews?: string;
    releases?: string;
    ratings?: string;
    advice?: string;
  } = {
    resync: 'skipped',
    recompute: 'not run',
    metrics: 'not configured',
  };

  // Nothing else can work on a database without its tables, so this comes first and is fatal.
  try {
    const applied = await deps.migrate();
    if (applied.length > 0) out.migrated = applied;
  } catch (err) {
    return Response.json({ migrate: message(err) }, { status: 500 });
  }
  // Marked before the work: whoever arrives in the meantime should not start a second one.
  await store.touchSource('heartbeat', now, true);

  if (!deps.github) {
    out.resync = 'not configured';
  } else {
    // First what waits in GitHub's delivery log, so the resync and the recompute see it.
    out.buffer = await drain(deps, deps.github);
    const last = (await store.getSources()).find((s) => s.source === 'github_resync');
    const lastAttempt = Math.max(last?.lastOkAt?.getTime() ?? 0, last?.lastErrorAt?.getTime() ?? 0);
    if (now.getTime() - lastAttempt >= RESYNC_EVERY_MIN * MINUTE) {
      try {
        const { drift } = await deps.github.resync(store, now);
        await store.touchSource('github_resync', now, true);
        out.resync = 'ok';
        // The first resync finds everything new; after that, finding old changes means the
        // webhooks that should have reported them never came.
        if (drift > 0 && last?.lastOkAt) {
          await store.touchSource('github_webhook', now, false, `сверка нашла изменения, о которых вебхуки не сообщили: ${drift}`);
        }
      } catch (err) {
        out.resync = message(err);
        await store.touchSource('github_resync', now, false, out.resync).catch(() => {});
      }
      try {
        const failed = await deps.github.failedDeliveriesSince(new Date(now.getTime() - 60 * MINUTE));
        if (failed > 0) {
          await store.touchSource('github_webhook', now, false, `GitHub не смог доставить вебхуков за последний час: ${failed}`);
        }
      } catch {
        /* the resync result above already tells the story */
      }
      await store.pruneEvents(new Date(now.getTime() - EVENTS_KEPT_DAYS * 1440 * MINUTE)).catch(() => {});
    }
  }

  // Friday's tips before the recompute, so the Friday message can carry them.
  if (deps.advise) {
    try {
      out.advice = await collectAdvice(store, now, deps.advise);
    } catch (err) {
      out.advice = message(err).slice(0, 300);
    }
  }

  let status = 200;
  try {
    out.recompute = await deps.recompute();
  } catch (err) {
    out.recompute = message(err);
    status = 500;
  }

  // Metrics: each source once a day, statuses only in the answer (tick.yml must not print numbers,
  // and these carry none). Before the documents, whose first read can be long.
  if (deps.metrics) {
    try {
      out.metrics = await collectMetrics(store, now, deps.metrics);
    } catch (err) {
      out.metrics = message(err);
    }
  }

  // App Store reviews: every 6 hours, a status only in the answer.
  if (deps.reviews) {
    try {
      out.reviews = await collectReviews(store, now, deps.reviews);
    } catch (err) {
      out.reviews = message(err);
      await store.touchSource('appstore_reviews', now, false, out.reviews.slice(0, 300)).catch(() => {});
    }
  }

  // App Store versions and TestFlight builds: every tick, a status only in the answer.
  if (deps.releases) {
    try {
      out.releases = await collectReleases(store, now, deps.releases);
    } catch (err) {
      out.releases = message(err);
      await store.touchSource('appstore_releases', now, false, out.releases.slice(0, 300)).catch(() => {});
    }
  }

  // App ratings: a few countries a tick until every storefront is read today, a status only.
  if (deps.ratings) {
    try {
      out.ratings = await collectRatings(store, now, deps.ratings);
    } catch (err) {
      out.ratings = message(err);
      await store.touchSource('appstore_ratings', now, false, out.ratings.slice(0, 300)).catch(() => {});
    }
  }

  // What the repositories say about themselves (the project standard): the marked ones every
  // tick, all of them every hour, which also repairs a push whose webhook never came. Last,
  // because the first read of many repositories is long and nothing above may wait for it.
  if (deps.github) {
    try {
      const last = (await store.getSources()).find((s) => s.source === 'docs_sync');
      const lastAttempt = Math.max(last?.lastOkAt?.getTime() ?? 0, last?.lastErrorAt?.getTime() ?? 0);
      const all = now.getTime() - lastAttempt >= DOCS_EVERY_MIN * MINUTE;
      if (all || (await store.listDocsState()).some((r) => r.dirty)) {
        await deps.github.syncDocs(store, now, { all });
        if (all) await store.touchSource('docs_sync', now, true);
        out.docs = 'ok';
      }
    } catch (err) {
      out.docs = message(err);
      await store.touchSource('docs_sync', now, false, out.docs).catch(() => {});
    }
  }
  return Response.json(out, { status });
}
