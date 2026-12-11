import { releaseSummaries, type AppBuild, type AppRecord, type AppVersion, type ReleaseSummary } from '@/lib/domain/releases';
import type { Snapshot } from '@/lib/domain/types';
import type { Store } from '@/lib/store/store';

const DAY = 86_400_000;
/** Builds this old no longer say anything; PRs this old count against no release. */
const BUILDS_DAYS = 120;
const PRS_DAYS = 365;

export interface ReleasesData {
  apps: AppRecord[];
  versions: AppVersion[];
  builds: AppBuild[];
  summaries: ReleaseSummary[];
}

/**
 * The apps, their versions and builds, and what each has; empty before the first read and right
 * after a deploy, when the tables may not exist yet.
 */
export async function loadReleases(store: Store, snap: Pick<Snapshot, 'repos' | 'projects'>, now: Date): Promise<ReleasesData> {
  try {
    const [apps, versions, builds, merged] = await Promise.all([
      store.listApps(),
      store.listAppVersions(),
      store.listAppBuilds(new Date(now.getTime() - BUILDS_DAYS * DAY)),
      store.listMergedPrs(new Date(now.getTime() - PRS_DAYS * DAY)),
    ]);
    const mine = apps.filter((a) => a.projectId !== null);
    return { apps, versions, builds, summaries: releaseSummaries(mine, versions, builds, merged, snap.repos, snap.projects) };
  } catch {
    return { apps: [], versions: [], builds: [], summaries: [] };
  }
}
