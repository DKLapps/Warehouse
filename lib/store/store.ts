import type { Launch } from '@/lib/domain/manager';
import type { RepoStandard } from '@/lib/domain/standard';
import type { ClosedTask } from '@/lib/domain/week';
import type { Review, ReviewStatus } from '@/lib/domain/feedback';
import type { AppBuild, AppRecord, AppVersion } from '@/lib/domain/releases';
import type { MetricDay, MetricRead, MetricSource } from '@/lib/domain/metrics';

export interface LaunchTask {
  repo: string;
  taskId: string;
  title: string;
  projectId: string | null;
}
import type { DesiredItem } from '@/lib/domain/attention';
import type { ItemChanges, ItemPatch, StoredItem } from '@/lib/domain/items';
import type { ProjectDoc } from '@/lib/domain/docs';
import type { Job, Project, PullRequest, Repo, Run, Session, Settings, Snapshot } from '@/lib/domain/types';

export type SourceName =
  | 'github_webhook'
  | 'github_resync'
  | 'session_hook'
  | 'reconcile'
  | 'heartbeat'
  | 'docs_sync'
  | 'vercel_cron'
  | 'actions_schedule'
  | 'appstore_reviews'
  | 'appstore_releases'
  | MetricSource;

export type PrPatch = Partial<Pick<PullRequest, 'checks' | 'headSha' | 'mergeable' | 'sessionId'>>;

export interface SourceHealth {
  source: SourceName;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  note: string | null;
}

export interface DocsState {
  repo: string;
  defaultBranch: string;
  treeSha: string | null;
  dirty: boolean;
  syncedAt: Date | null;
  /** What the last check of the standard found; null until the first one. */
  standard: RepoStandard | null;
}

export type SessionPatch = Partial<Omit<Session, 'id'>> & { id: string };

/** Everything the service keeps. One implementation (Postgres); tests run it on PGlite. */
export interface Store {
  /** What the rules and the board need: open PRs, live and recent runs, live jobs, current sessions. */
  loadSnapshot(now: Date): Promise<Snapshot>;
  /** Finished jobs of the last 14 days, for duration estimates. */
  /** The finished macOS jobs of the last 14 days (`isMacJob`): all the queue and the charts use. */
  loadJobHistory(now: Date): Promise<Job[]>;
  /** Every item that is not resolved. */
  loadItems(): Promise<StoredItem[]>;
  getItem(id: string): Promise<StoredItem | null>;
  getSettings(): Promise<Settings>;
  getSources(): Promise<SourceHealth[]>;
  getPr(repo: string, number: number): Promise<PullRequest | null>;
  getRun(id: number): Promise<Run | null>;
  getJob(id: number): Promise<Job | null>;
  getSession(id: string): Promise<Session | null>;
  getRepo(fullName: string): Promise<Repo | null>;
  findOpenPr(repo: string, branch: string): Promise<PullRequest | null>;
  listOpenPrsByHead(repo: string, headSha: string): Promise<PullRequest[]>;
  listRunsByHead(repo: string, headSha: string): Promise<Run[]>;

  applyItemChanges(changes: ItemChanges, now: Date): Promise<void>;
  patchItem(id: string, patch: ItemPatch): Promise<void>;
  /**
   * Takes the right to notify about these items. False when another worker holds it: two
   * recomputes may run at once, and only one of them may write to Telegram.
   */
  claimNotify(itemIds: string[], now: Date): Promise<boolean>;
  /** Gives the claim back after a failed send, so the next run may retry at once. */
  releaseNotify(itemIds: string[]): Promise<void>;
  /** Records a successful send and frees the claim. */
  markNotified(
    itemIds: string[],
    at: Date,
    messageId: number | null,
    textByItem: Record<string, string>,
  ): Promise<void>;
  patchSettings(patch: Partial<Settings>): Promise<void>;
  /**
   * Takes this morning's digest: records it as sent at `now` only if the last digest is still `prev`.
   * False when another worker took it first.
   */
  claimDigest(prev: Date | null, now: Date): Promise<boolean>;
  /** Launches created since `since`, and the live ones (approved, claimed, started) of any age. */
  listLaunches(since: Date): Promise<Launch[]>;
  approveLaunch(t: LaunchTask, now: Date): Promise<'ok' | 'taken'>;
  dismissLaunch(t: LaunchTask, now: Date): Promise<void>;
  /**
   * The owner started the task from the page: its approved launch, or a new one, becomes started with
   * no session. 'taken' when another live launch holds the task.
   */
  startByOwner(t: LaunchTask, now: Date): Promise<'ok' | 'taken'>;
  releaseLaunch(id: string, now: Date): Promise<boolean>;
  /**
   * Takes launches for the executor, atomically: approved ones by id become claimed, and new claimed
   * ones are made for `fresh` tasks. A task already live is not taken twice; a claim left without a
   * session for an hour is marked failed and gives way. Returns what was taken.
   */
  claimLaunches(ids: string[], fresh: LaunchTask[], now: Date): Promise<Launch[]>;
  markStarted(id: string, sessionId: string, now: Date): Promise<boolean>;
  markFailed(id: string, error: string, now: Date): Promise<boolean>;

  upsertSession(session: SessionPatch): Promise<void>;
  /**
   * Sessions without a project that a pull request names (through its commit trailers) take that
   * pull request's project, repository and branch.
   */
  adoptSessionsFromPrs(): Promise<void>;
  upsertPr(pr: PullRequest): Promise<void>;
  /**
   * Changes only the given fields of a stored PR. Writers that know one part of a PR (its checks,
   * a new head after a push, the session from a commit trailer) use this, so two of them at once
   * never overwrite each other's fields with a stale copy.
   */
  patchPr(repo: string, number: number, patch: PrPatch): Promise<void>;
  /** «Can merge» of every open PR of the repository becomes unknown: its default branch moved. */
  forgetMergeable(repo: string): Promise<void>;
  /** The stored repository with this GitHub id, under whatever name it was stored. */
  getRepoByGithubId(githubId: number): Promise<Repo | null>;
  setRepoGithubId(fullName: string, githubId: number): Promise<void>;
  /**
   * The owner renamed a repository: everything stored under the old name moves to the new one,
   * and the repository keeps its project.
   */
  renameRepo(from: string, to: string): Promise<void>;
  upsertRun(run: Run): Promise<void>;
  upsertJob(job: Job): Promise<void>;
  /** Registers a repository; a repository nobody has seen gets a project named `projectName`. */
  ensureRepo(fullName: string, defaultBranch: string, projectName: string): Promise<Repo>;
  renameProject(id: string, name: string): Promise<void>;
  /** Moves a repository to another project and drops the project it leaves if that is now empty. */
  moveRepo(fullName: string, projectId: string): Promise<void>;

  /** Every record of the project standard read so far, all repositories. */
  /**
   * `bodies: false` leaves the text out, all but the rule numbers it cites ("DOC-2 REL-7"): for the
   * summaries read on every poll.
   */
  listDocs(opts?: { bodies?: boolean }): Promise<ProjectDoc[]>;
  listRepoDocs(repo: string): Promise<ProjectDoc[]>;
  /** The whole set a repository holds now: what is not in it is gone. Clears the "read again" mark. */
  replaceRepoDocs(repo: string, docs: ProjectDoc[], treeSha: string, now: Date): Promise<void>;
  /** Asks for the repository's docs to be read at the next tick; `false` takes the request back. */
  markDocsDirty(repo: string, dirty?: boolean): Promise<void>;
  listDocsState(): Promise<DocsState[]>;
  saveRepoStandard(repo: string, standard: RepoStandard): Promise<void>;
  /** Tasks that left docs/backlog/ for the archive, recorded when the sync sees them go. */
  recordClosedTasks(repo: string, tasks: ClosedTask[], now: Date): Promise<void>;
  listClosedTasks(since: Date): Promise<(ClosedTask & { repo: string; closedAt: Date })[]>;
  /** PRs merged since `since` (a merged PR's last update is its merge). */
  listMergedPrs(since: Date): Promise<PullRequest[]>;
  /** Adds the reviews it has not seen and refreshes the others; the owner's status stays. */
  saveReviews(reviews: Review[], now: Date): Promise<void>;
  /** The newest reviews first; `status` narrows them. */
  listReviews(opts?: { status?: ReviewStatus; limit?: number }): Promise<Review[]>;
  /** False when there is no such review. */
  setReviewStatus(id: string, status: ReviewStatus): Promise<boolean>;
  /** The owner's apps as App Store Connect lists them, with the project each was matched to. */
  saveApps(apps: AppRecord[], now: Date): Promise<void>;
  listApps(): Promise<AppRecord[]>;
  /**
   * One app's newest versions and builds. A version whose state changed gets `stateSince` now; one
   * seen for the first time too, unless this is the app's first read (then it is null: unknown).
   */
  saveAppReleases(app: string, versions: Omit<AppVersion, 'stateSince'>[], builds: AppBuild[], now: Date): Promise<void>;
  listAppVersions(): Promise<AppVersion[]>;
  /** Builds uploaded since `since`, the newest first. */
  listAppBuilds(since: Date): Promise<AppBuild[]>;
  /** Takes this week's report, as `claimDigest` takes the morning's. */
  claimWeekly(prev: Date | null, now: Date): Promise<boolean>;

  touchSource(source: SourceName, at: Date, ok: boolean, note?: string | null): Promise<void>;
  /** Writes days of metrics; a day already stored for the same app, source and metric is replaced. */
  upsertMetricDays(rows: MetricDay[]): Promise<void>;
  /** Every stored day from `from` (YYYY-MM-DD) on. */
  loadMetricDays(from: string): Promise<MetricDay[]>;
  /** The days a source has read (`revenuecat:<key>` per RevenueCat key), oldest first. */
  loadMetricReads(source: string): Promise<MetricRead[]>;
  markMetricReads(source: string, days: string[], complete: boolean, at: Date): Promise<void>;
  recordEvent(source: SourceName, deliveryId: string, payload: unknown, now: Date): Promise<'new' | 'duplicate'>;
  /** Forgets a delivery whose apply failed, so the sender's retry is applied, not dropped as a duplicate. */
  forgetEvent(source: SourceName, deliveryId: string): Promise<void>;
  pruneEvents(olderThan: Date): Promise<void>;
}

export type { DesiredItem, ItemChanges, ItemPatch, StoredItem, Project };
