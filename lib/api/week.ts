import { buildBacklogView } from '@/lib/domain/backlog';
import { addDays, isoDay, ownerFromDocs, summarize } from '@/lib/domain/metrics';
import { standardSummary } from '@/lib/domain/standard';
import { weekReleaseLines } from '@/lib/domain/releases';
import { weeklyReport, type WeekReport } from '@/lib/domain/week';
import { loadReleases } from './releases';
import type { Store } from '@/lib/store/store';

const DAY = 86_400_000;

/**
 * Everything the weekly report needs, read from the store. Each source may fail on its own (a table
 * not created yet right after a deploy, metrics never set up): the report goes on without it.
 */
export async function loadWeek(store: Store, now: Date): Promise<WeekReport> {
  const since = new Date(now.getTime() - 7 * DAY);
  const [snap, settings, items, merged, closed, docs, docsState, rows, apps] = await Promise.all([
    store.loadSnapshot(),
    store.getSettings(),
    store.loadItems(),
    store.listMergedPrs(since).catch(() => []),
    store.listClosedTasks(since).catch(() => []),
    store.listDocs({ bodies: false }).catch(() => null),
    store.listDocsState().catch(() => null),
    store.loadMetricDays(addDays(isoDay(now), -16)).catch(() => null),
    store.listApps().catch(() => []),
  ]);
  const view = buildBacklogView(snap.projects, snap.repos, docs ?? [], now);
  const rel = await loadReleases(store, snap, now);
  const releases = weekReleaseLines(rel.apps, rel.versions, rel.builds, since, now, snap.projects);
  const metrics = rows && docs ? summarize(rows, ownerFromDocs(snap.projects, snap.repos, docs, settings.revenuecatProjects, apps), 7, now) : null;
  return weeklyReport(
    {
      projects: snap.projects,
      repos: snap.repos,
      merged,
      closed,
      items,
      ownerTasks: view.ownerTasks,
      standard: docs && docsState ? standardSummary(snap.projects, snap.repos, docsState, view) : null,
      metrics,
      releases,
    },
    now,
  );
}

/** The «Неделя» page. Money is in it, so it is behind the owner's sign-in like the metrics. */
export async function handleWeek(deps: { store: Store; now: Date; isOwner: () => Promise<boolean> }): Promise<Response> {
  if (!(await deps.isOwner())) return new Response(null, { status: 401 });
  return Response.json(await loadWeek(deps.store, deps.now), { headers: { 'cache-control': 'no-store' } });
}
