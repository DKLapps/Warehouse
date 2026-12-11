/**
 * Releases: what of each app is in the App Store, what is on its way through Apple's review, what
 * sits in TestFlight, and what `main` holds that none of them has yet. Pure: the tick reads App
 * Store Connect (`lib/metrics/releases.ts`), the store keeps versions and builds, the board and the
 * week read them here.
 */
import { plural } from '@/components/format';
import type { DesiredItem } from './attention';
import { storeAppId } from './metrics';
import type { PullRequest } from './types';

export interface AppRecord {
  /** The App Store id of the app. */
  id: string;
  name: string;
  bundleId: string | null;
  projectId: string | null;
}

export interface AppVersion {
  /** Apple's id of the App Store version. */
  id: string;
  app: string;
  version: string;
  /** `appVersionState`, or the older `appStoreState` where that is all there is. */
  state: string;
  platform: string | null;
  createdAt: Date;
  buildNumber: string | null;
  buildUploadedAt: Date | null;
  /** When Warehouse first saw this state; null for what was already so at the first read. */
  stateSince: Date | null;
}

export interface AppBuild {
  id: string;
  app: string;
  /** The build number (`CFBundleVersion`). */
  number: string;
  /** The version the build is for (`CFBundleShortVersionString`). */
  version: string | null;
  uploadedAt: Date;
  processing: string | null;
  expired: boolean;
  expiresAt: Date | null;
}

const DAY = 86_400_000;

/** When a release goes quiet enough to say so. */
export const RELEASE = {
  /** The newest TestFlight build expires within this many days. */
  expiringDays: 7,
  /** A PR merged this long ago is still in no TestFlight build. */
  behindDays: 7,
  /** A build newer than the App Store has lain this long without going to Apple. */
  unsentDays: 14,
};

const LIVE = new Set(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION']);
const GONE = new Set(['REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE']);
const REJECTED = new Set(['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const WAITING = new Set(['PENDING_DEVELOPER_RELEASE', 'WAITING_FOR_EXPORT_COMPLIANCE']);
/** States of a version that has not been sent to Apple yet. */
const UNSENT = new Set(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'DEVELOPER_REJECTED']);
const SENT = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW']);

export const STATE_LABEL: Record<string, string> = {
  READY_FOR_SALE: 'в App Store',
  READY_FOR_DISTRIBUTION: 'в App Store',
  PREPARE_FOR_SUBMISSION: 'готовится',
  READY_FOR_REVIEW: 'ждёт отправки',
  WAITING_FOR_REVIEW: 'ждёт проверки',
  IN_REVIEW: 'на проверке',
  WAITING_FOR_EXPORT_COMPLIANCE: 'ждёт ответа об экспорте',
  PENDING_DEVELOPER_RELEASE: 'одобрена, ждёт выпуска',
  PENDING_APPLE_RELEASE: 'выходит',
  ACCEPTED: 'выходит',
  PROCESSING_FOR_DISTRIBUTION: 'выходит',
  REJECTED: 'отклонена',
  METADATA_REJECTED: 'отклонено описание',
  INVALID_BINARY: 'сборка не принята',
  DEVELOPER_REJECTED: 'отозвана',
  REPLACED_WITH_NEW_VERSION: 'заменена',
  REMOVED_FROM_SALE: 'снята с продажи',
  DEVELOPER_REMOVED_FROM_SALE: 'снята с продажи',
};

export const stateLabel = (state: string) => STATE_LABEL[state] ?? state.toLowerCase().replace(/_/g, ' ');

// ---- reading App Store Connect (JSON:API) ----

type Resource = { type?: unknown; id?: unknown; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: unknown }> };

const resources = (json: unknown, key: 'data' | 'included'): Resource[] => {
  const v = (json as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? (v as Resource[]) : [];
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const date = (v: unknown): Date | null => {
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const relId = (r: Resource, name: string): string | null => {
  const data = r.relationships?.[name]?.data as { id?: unknown } | null | undefined;
  return typeof data?.id === 'string' ? data.id : null;
};
const included = (json: unknown, type: string) =>
  new Map(resources(json, 'included').filter((r) => r.type === type && typeof r.id === 'string').map((r) => [r.id as string, r.attributes ?? {}]));

export function parseApps(json: unknown): { id: string; name: string; bundleId: string | null }[] {
  return resources(json, 'data').flatMap((r) => {
    const name = str(r.attributes?.name);
    return r.type === 'apps' && typeof r.id === 'string' && name ? [{ id: r.id, name, bundleId: str(r.attributes?.bundleId) }] : [];
  });
}

export function parseVersions(json: unknown, app: string): Omit<AppVersion, 'stateSince'>[] {
  const builds = included(json, 'builds');
  return resources(json, 'data').flatMap((r) => {
    const a = r.attributes ?? {};
    const version = str(a.versionString);
    const state = str(a.appVersionState) ?? str(a.appStoreState);
    const createdAt = date(a.createdDate);
    if (r.type !== 'appStoreVersions' || typeof r.id !== 'string' || !version || !state || !createdAt) return [];
    const b = builds.get(relId(r, 'build') ?? '');
    return [{ id: r.id, app, version, state, platform: str(a.platform), createdAt, buildNumber: str(b?.version), buildUploadedAt: date(b?.uploadedDate) }];
  });
}

export function parseBuilds(json: unknown, app: string): AppBuild[] {
  const versions = included(json, 'preReleaseVersions');
  return resources(json, 'data').flatMap((r) => {
    const a = r.attributes ?? {};
    const number = str(a.version);
    const uploadedAt = date(a.uploadedDate);
    if (r.type !== 'builds' || typeof r.id !== 'string' || !number || !uploadedAt) return [];
    return [
      {
        id: r.id,
        app,
        number,
        version: str(versions.get(relId(r, 'preReleaseVersion') ?? '')?.version),
        uploadedAt,
        processing: str(a.processingState),
        expired: a.expired === true,
        expiresAt: date(a.expirationDate),
      },
    ];
  });
}

// ---- which app is whose ----

const squash = (s: string) => s.toLowerCase().replace(/[\s_.\-–—:]/g, '');

/**
 * The project of each app: the passport's store link first; an app not in the App Store yet by its
 * name or bundle id holding the project's name. The longest project name wins a tie.
 */
export function matchApps(
  apps: { id: string; name: string; bundleId: string | null }[],
  repos: { fullName: string; projectId: string }[],
  docs: { repo: string; kind: string; fields: Record<string, unknown> }[],
  projects: { id: string; name: string }[],
): AppRecord[] {
  const projectOf = new Map(repos.map((r) => [r.fullName, r.projectId]));
  const byStore = new Map<string, string>();
  for (const d of docs) {
    if (d.kind !== 'project') continue;
    const links = d.fields.links;
    const store = links && typeof links === 'object' ? (links as Record<string, unknown>).store : undefined;
    const id = storeAppId(typeof store === 'string' ? store : null);
    const projectId = projectOf.get(d.repo);
    if (id && projectId) byStore.set(id, projectId);
  }
  const names = projects.map((p) => ({ id: p.id, key: squash(p.name) })).filter((p) => p.key.length >= 3).sort((a, b) => b.key.length - a.key.length);
  return apps.map((a) => {
    const hay = `${squash(a.name)} ${squash(a.bundleId ?? '')}`;
    const projectId = byStore.get(a.id) ?? names.find((p) => hay.includes(p.key))?.id ?? null;
    return { ...a, projectId };
  });
}

// ---- what each app is called ----

/**
 * The name the texts use for each app: the project's name when the project has only this app,
 * otherwise the App Store name up to its first «:», «.», «–» or «—» («Paws World. Cat Match 3» →
 * «Paws World»). Apps of no project are cut the same way.
 */
export function shortAppNames(apps: AppRecord[], projects: { id: string; name: string }[]): Map<string, string> {
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const count = new Map<string, number>();
  for (const a of apps) if (a.projectId) count.set(a.projectId, (count.get(a.projectId) ?? 0) + 1);
  return new Map(
    apps.map((a) => {
      const project = a.projectId ? projectName.get(a.projectId) : undefined;
      if (project && count.get(a.projectId!) === 1) return [a.id, project];
      const cut = a.name.split(/[:.–—]/)[0]!.trim();
      return [a.id, cut || a.name];
    }),
  );
}

// ---- what each app has ----

export interface ReleaseSummary {
  /** `label` is the short name the texts use (`shortAppNames`). */
  app: { id: string; name: string; label: string };
  projectId: string | null;
  live: { id: string; version: string; buildNumber: string | null; buildUploadedAt: Date | null } | null;
  pending: { id: string; version: string; state: string; label: string; since: Date } | null;
  /** The newest TestFlight build that is not expired or broken. */
  build: { id: string; number: string; version: string | null; uploadedAt: Date; expiresAt: Date | null } | null;
  /** PRs of the project's repositories merged after the live version's build was uploaded. */
  prsSinceLive: number | null;
  /** …and after the newest build. */
  prsSinceBuild: number | null;
  /** The oldest PR merge newer than the newest build. */
  oldestUnbuilt: Date | null;
}

const BROKEN = new Set(['FAILED', 'INVALID']);

export function releaseSummaries(
  apps: AppRecord[],
  versions: AppVersion[],
  builds: AppBuild[],
  merged: PullRequest[],
  repos: { fullName: string; projectId: string }[],
  projects: { id: string; name: string }[],
): ReleaseSummary[] {
  const projectOf = new Map(repos.map((r) => [r.fullName, r.projectId]));
  const labels = shortAppNames(apps, projects);
  return apps.map((a) => {
    const mine = versions.filter((v) => v.app === a.id).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
    const live = mine.find((v) => LIVE.has(v.state)) ?? null;
    const pending = mine.find((v) => !LIVE.has(v.state) && !GONE.has(v.state) && (!live || v.createdAt > live.createdAt)) ?? null;
    const build =
      builds
        .filter((b) => b.app === a.id && !b.expired && !BROKEN.has(b.processing ?? ''))
        .sort((x, y) => y.uploadedAt.getTime() - x.uploadedAt.getTime())[0] ?? null;
    const prs = a.projectId === null ? [] : merged.filter((p) => p.state === 'merged' && projectOf.get(p.repo) === a.projectId);
    const after = (d: Date | null | undefined) => (d ? prs.filter((p) => p.updatedAt > d) : null);
    const unbuilt = after(build?.uploadedAt);
    return {
      app: { id: a.id, name: a.name, label: labels.get(a.id) ?? a.name },
      projectId: a.projectId,
      live: live && { id: live.id, version: live.version, buildNumber: live.buildNumber, buildUploadedAt: live.buildUploadedAt },
      pending: pending && { id: pending.id, version: pending.version, state: pending.state, label: stateLabel(pending.state), since: pending.stateSince ?? pending.createdAt },
      build: build && { id: build.id, number: build.number, version: build.version, uploadedAt: build.uploadedAt, expiresAt: build.expiresAt },
      prsSinceLive: after(live?.buildUploadedAt)?.length ?? null,
      prsSinceBuild: unbuilt?.length ?? null,
      oldestUnbuilt: unbuilt && unbuilt.length > 0 ? new Date(Math.min(...unbuilt.map((p) => p.updatedAt.getTime()))) : null,
    };
  });
}

/** 1.10 is newer than 1.9: versions compare by their numbers. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const buildName = (b: { number: string; version: string | null }) => (b.version ? `${b.version} (${b.number})` : `(${b.number})`);

/**
 * What a release needs from the owner (a rejected version, an approved one nobody released) and
 * what has gone quiet (an expiring build, changes no build carries, a build never sent to Apple).
 * The texts carry no day counts: a dismissed item comes back only when its text changes.
 */
export function releaseAlerts(summaries: ReleaseSummary[], now: Date): DesiredItem[] {
  const out: DesiredItem[] = [];
  const item = (key: string, kind: DesiredItem['kind'], level: DesiredItem['level'], s: ReleaseSummary, text: string, since: Date): DesiredItem => ({
    key, kind, level, projectId: s.projectId, text, sessionId: null, pr: null, repo: null, since,
  });
  for (const s of summaries) {
    const name = s.app.label;
    const p = s.pending;
    if (p && REJECTED.has(p.state)) {
      const what = p.state === 'METADATA_REJECTED' ? `описание ${name} ${p.version}` : p.state === 'INVALID_BINARY' ? `сборку ${name} ${p.version}` : `${name} ${p.version}`;
      out.push(item(`release:${p.id}:rejected`, 'release_rejected', 'request', s, `Apple отклонил ${what}`, p.since));
    }
    if (p && WAITING.has(p.state)) {
      const text = p.state === 'PENDING_DEVELOPER_RELEASE' ? `${name} ${p.version} одобрена Apple и ждёт выпуска` : `${name} ${p.version} ждёт ответа об экспорте`;
      out.push(item(`release:${p.id}:waiting`, 'release_waiting', 'request', s, text, p.since));
    }
    const b = s.build;
    if (!b) continue;
    if (b.expiresAt && b.expiresAt.getTime() - now.getTime() <= RELEASE.expiringDays * DAY) {
      out.push(item(`release:${b.id}:expiring`, 'testflight_expiring', 'note', s, `${name}: сборка ${buildName(b)} в TestFlight скоро истечёт`, b.uploadedAt));
    }
    if (s.oldestUnbuilt && now.getTime() - s.oldestUnbuilt.getTime() >= RELEASE.behindDays * DAY) {
      out.push(item(`release:${b.id}:behind`, 'release_behind', 'note', s, `${name}: в main есть изменения, которых нет в TestFlight`, s.oldestUnbuilt));
    }
    const sent = p && p.version === b.version && !UNSENT.has(p.state);
    if (
      s.live &&
      b.version &&
      compareVersions(b.version, s.live.version) > 0 &&
      !sent &&
      now.getTime() - b.uploadedAt.getTime() >= RELEASE.unsentDays * DAY
    ) {
      out.push(item(`release:${b.id}:unsent`, 'build_unsent', 'note', s, `${name} ${buildName(b)} лежит в TestFlight и не отправлена в App Store`, b.uploadedAt));
    }
  }
  return out;
}

// ---- the week ----

/** Each project's releases of the week, as lines of the weekly report. */
export function weekReleaseLines(
  apps: AppRecord[],
  versions: AppVersion[],
  builds: AppBuild[],
  from: Date,
  to: Date,
  projects: { id: string; name: string }[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const labels = shortAppNames(apps.filter((a) => a.projectId), projects);
  const inWeek = (d: Date | null) => !!d && d >= from && d <= to;
  for (const a of apps) {
    if (!a.projectId) continue;
    const name = labels.get(a.id) ?? a.name;
    const vs = versions.filter((v) => v.app === a.id && inWeek(v.stateSince));
    const pick = (states: Set<string>, label: string) =>
      vs.filter((v) => states.has(v.state)).map((v) => `${label}: ${name} ${v.version}`);
    const lines = [
      ...pick(LIVE, 'вышла в App Store'),
      ...pick(SENT, 'отправлена в Apple'),
      ...pick(new Set(['PENDING_DEVELOPER_RELEASE']), 'одобрена Apple'),
      ...pick(REJECTED, 'отклонена Apple'),
    ];
    const bs = builds.filter((b) => b.app === a.id && inWeek(b.uploadedAt)).sort((x, y) => y.uploadedAt.getTime() - x.uploadedAt.getTime());
    if (bs.length > 0) lines.push(`TestFlight: ${plural(bs.length, ['сборка', 'сборки', 'сборок'])}, последняя ${buildName(bs[0]!)}`);
    if (lines.length > 0) out[a.projectId] = [...(out[a.projectId] ?? []), ...lines];
  }
  return out;
}

// ---- the board ----

/** One app as the board shows it: plain values, ages in whole days. */
export interface ReleaseRow {
  app: string;
  live: { version: string; days: number | null } | null;
  pending: { version: string; label: string; tone: 'owner' | 'rejected' | 'plain'; days: number } | null;
  build: { name: string; days: number; expiresInDays: number | null } | null;
  prsSinceLive: number | null;
  prsSinceBuild: number | null;
}

const days = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / DAY));

/** Each project's apps, for the board; apps without a project are left to the sources. */
export function releaseBoard(summaries: ReleaseSummary[], now: Date): Record<string, ReleaseRow[]> {
  const out: Record<string, ReleaseRow[]> = {};
  for (const s of summaries) {
    if (!s.projectId) continue;
    const p = s.pending;
    const row: ReleaseRow = {
      app: s.app.label,
      live: s.live && { version: s.live.version, days: s.live.buildUploadedAt ? days(s.live.buildUploadedAt, now) : null },
      pending: p && {
        version: p.version,
        label: p.label,
        tone: REJECTED.has(p.state) ? 'rejected' : WAITING.has(p.state) ? 'owner' : 'plain',
        days: days(p.since, now),
      },
      build: s.build && {
        name: buildName(s.build),
        days: days(s.build.uploadedAt, now),
        expiresInDays: s.build.expiresAt ? Math.max(0, Math.ceil((s.build.expiresAt.getTime() - now.getTime()) / DAY)) : null,
      },
      prsSinceLive: s.prsSinceLive,
      prsSinceBuild: s.prsSinceBuild,
    };
    (out[s.projectId] ??= []).push(row);
  }
  return out;
}
