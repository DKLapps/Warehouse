import type { DesiredItem, ItemKind, ItemLevel } from '@/lib/domain/attention';
import type { ItemChanges, ItemPatch, ItemStatus, StoredItem } from '@/lib/domain/items';
import {
  DEFAULT_SETTINGS,
  type Checks,
  type Project,
  type PullRequest,
  type Repo,
  type Settings,
  type Snapshot,
} from '@/lib/domain/types';
import type { DocsState, SourceHealth, SourceName, Store } from './store';
import type { ClosedTask } from '@/lib/domain/week';
import type { Review, ReviewStatus } from '@/lib/domain/feedback';
import type { AppBuild, AppRecord, AppVersion } from '@/lib/domain/releases';
import type { DocKind, ProjectDoc } from '@/lib/domain/docs';
import type { RepoStandard } from '@/lib/domain/standard';
import type { MetricDay, MetricName, MetricRead, MetricSource } from '@/lib/domain/metrics';
import type { PromoAdvice } from '@/lib/domain/advice';
import { RATINGS_SOURCE, ratingDays, type Rating } from '@/lib/domain/ratings';

/** The one thing the store needs from a Postgres driver. */
export interface Sql {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
  /** Runs one or more statements with no parameters and no result (migrations). */
  exec(text: string): Promise<void>;
}

type Row = Record<string, unknown>;

// Values cross the driver boundary in forms every driver agrees on: timestamps as ISO strings
// cast in SQL; arrays and JSON as text cast `::text::jsonb`. The double cast matters: with a bare
// `::jsonb` postgres.js sees a jsonb parameter and JSON-encodes the already-encoded string, so the
// server receives a string scalar instead of the array. bigint comes back as a string from some drivers.
const ts = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const date = (v: unknown): Date | null => (v === null || v === undefined ? null : v instanceof Date ? v : new Date(String(v)));
const must = (v: unknown): Date => date(v) as Date;
const num = (v: unknown): number => Number(v);
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const toPr = (r: Row): PullRequest => ({
  repo: String(r.repo),
  number: num(r.number),
  title: String(r.title),
  branch: String(r.branch),
  headSha: String(r.head_sha),
  state: r.state as PullRequest['state'],
  draft: Boolean(r.draft),
  mergeable: r.mergeable === null || r.mergeable === undefined ? null : Boolean(r.mergeable),
  checks: r.checks as Checks,
  openedAt: must(r.opened_at),
  updatedAt: must(r.updated_at),
  sessionId: str(r.session_id),
});

const toItem = (r: Row): StoredItem => ({
  id: String(r.id),
  key: String(r.key),
  kind: r.kind as ItemKind,
  level: r.level as ItemLevel,
  projectId: str(r.project_id),
  text: String(r.text),
  sessionId: str(r.session_id),
  pr: r.pr_repo ? { repo: String(r.pr_repo), number: num(r.pr_number) } : null,
  repo: str(r.repo),
  since: must(r.since),
  status: r.status as ItemStatus,
  firstSeenAt: must(r.first_seen_at),
  snoozedUntil: date(r.snoozed_until),
  dismissedText: str(r.dismissed_text),
  notifiedAt: date(r.notified_at),
  notifiedText: str(r.notified_text),
  telegramMessageId: r.telegram_message_id === null || r.telegram_message_id === undefined ? null : num(r.telegram_message_id),
  resolvedAt: date(r.resolved_at),
});

const toDoc = (r: Row): ProjectDoc => ({
  repo: String(r.repo),
  path: String(r.path),
  kind: String(r.kind) as DocKind,
  id: String(r.doc_id),
  title: r.title == null ? null : String(r.title),
  status: r.status == null ? null : String(r.status),
  fields: (typeof r.fields === 'string' ? JSON.parse(r.fields) : r.fields) as Record<string, unknown>,
  body: String(r.body),
  blobSha: String(r.blob_sha),
});

const toRepo = (r: Row): Repo => ({
  fullName: String(r.full_name),
  projectId: String(r.project_id),
  defaultBranch: String(r.default_branch),
});

const TIMESTAMP_COLUMNS = new Set([
  'reported_at',
  'rec_updated_at',
  'snoozed_until',
  'notified_at',
  'resolved_at',
  'last_digest_at',
  'last_weekly_at',
  'telegram_link_expires_at',
  'sessions_valid_after',
]);

/** `col = $n` assignments for a dynamic update, casting timestamps. */
function assignments(cols: Record<string, unknown>, offset = 0): { sets: string[]; values: unknown[] } {
  const names = Object.keys(cols);
  return {
    sets: names.map((c, i) => `${c} = $${i + 1 + offset}${TIMESTAMP_COLUMNS.has(c) ? '::timestamptz' : ''}`),
    values: names.map((c) => (cols[c] instanceof Date ? ts(cols[c] as Date) : cols[c])),
  };
}

function itemColumns(p: ItemPatch): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  if ('status' in p) c.status = p.status;
  if ('text' in p) c.text = p.text;
  if ('kind' in p) c.kind = p.kind;
  if ('level' in p) c.level = p.level;
  if ('projectId' in p) c.project_id = p.projectId;
  if ('sessionId' in p) c.session_id = p.sessionId;
  if ('snoozedUntil' in p) c.snoozed_until = p.snoozedUntil ?? null;
  if ('dismissedText' in p) c.dismissed_text = p.dismissedText;
  if ('notifiedAt' in p) c.notified_at = p.notifiedAt ?? null;
  if ('resolvedAt' in p) c.resolved_at = p.resolvedAt ?? null;
  return c;
}

function settingsColumns(p: Partial<Settings>): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  if ('quietStart' in p) c.quiet_start = p.quietStart;
  if ('quietEnd' in p) c.quiet_end = p.quietEnd;
  if ('timezone' in p) c.timezone = p.timezone;
  if ('telegramChatId' in p) c.telegram_chat_id = p.telegramChatId;
  if ('lastDigestAt' in p) c.last_digest_at = p.lastDigestAt ?? null;
  if ('lastWeeklyAt' in p) c.last_weekly_at = p.lastWeeklyAt ?? null;
  if ('sessionsValidAfter' in p) c.sessions_valid_after = p.sessionsValidAfter ?? null;
  if ('metricsTrialCostLimit' in p) c.metrics_trial_cost_limit = p.metricsTrialCostLimit;
  if ('metricsInDigest' in p) c.metrics_in_digest = p.metricsInDigest;
  if ('revenuecatProjects' in p) c.revenuecat_projects = JSON.stringify(p.revenuecatProjects ?? {});
  if ('promoAdvice' in p) c.promo_advice = p.promoAdvice ? JSON.stringify(p.promoAdvice) : null;
  if ('telegramLinkCode' in p) {
    c.telegram_link_code = p.telegramLinkCode?.code ?? null;
    c.telegram_link_expires_at = p.telegramLinkCode?.expiresAt ?? null;
  }
  return c;
}

const IDS = 'select jsonb_array_elements_text($1::text::jsonb)';

/** The stored map of RevenueCat projects; anything unreadable is no projects, not a failure. */
/** The stored tips, or null when absent or not in the shape written by settingsColumns. */
function parseAdvice(v: unknown): Settings['promoAdvice'] {
  if (typeof v !== 'string' || v === '') return null;
  try {
    const a = JSON.parse(v) as { at?: unknown; from?: unknown; to?: unknown; products?: unknown };
    if (typeof a.at !== 'string' || typeof a.from !== 'string' || typeof a.to !== 'string' || !Array.isArray(a.products)) return null;
    return { at: new Date(a.at), from: a.from, to: a.to, products: a.products as PromoAdvice['products'] };
  } catch {
    return null;
  }
}

function parseRcProjects(v: unknown): Settings['revenuecatProjects'] {
  try {
    const parsed: unknown = typeof v === 'string' ? JSON.parse(v) : v;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Settings['revenuecatProjects']) : {};
  } catch {
    return {};
  }
}

export class PgStore implements Store {
  constructor(private readonly sql: Sql) {}

  async loadSnapshot(): Promise<Snapshot> {
    const [projects, repos, prs] = await Promise.all([
      this.sql.query('select id, name from projects order by created_at, id'),
      this.sql.query('select * from repos order by full_name'),
      this.sql.query(`select * from pull_requests where state = 'open' order by repo, number`),
    ]);
    return {
      projects: projects.map((r): Project => ({ id: String(r.id), name: String(r.name) })),
      repos: repos.map(toRepo),
      prs: prs.map(toPr),
    };
  }

  async loadItems(): Promise<StoredItem[]> {
    return (await this.sql.query(`select * from items where status <> 'resolved' order by first_seen_at, id`)).map(toItem);
  }

  async getItem(id: string): Promise<StoredItem | null> {
    const [r] = await this.sql.query('select * from items where id = $1', [id]);
    return r ? toItem(r) : null;
  }

  async getSettings(): Promise<Settings> {
    const [r] = await this.sql.query('select * from settings where id = 1');
    if (!r) return DEFAULT_SETTINGS;
    return {
      quietStart: String(r.quiet_start),
      quietEnd: String(r.quiet_end),
      timezone: String(r.timezone),
      telegramChatId: str(r.telegram_chat_id),
      lastDigestAt: date(r.last_digest_at),
      lastWeeklyAt: date(r.last_weekly_at),
      telegramLinkCode: r.telegram_link_code
        ? { code: String(r.telegram_link_code), expiresAt: must(r.telegram_link_expires_at) }
        : null,
      sessionsValidAfter: date(r.sessions_valid_after),
      metricsTrialCostLimit: r.metrics_trial_cost_limit === undefined ? DEFAULT_SETTINGS.metricsTrialCostLimit : num(r.metrics_trial_cost_limit),
      metricsInDigest: r.metrics_in_digest === undefined ? DEFAULT_SETTINGS.metricsInDigest : Boolean(r.metrics_in_digest),
      revenuecatProjects: parseRcProjects(r.revenuecat_projects),
      promoAdvice: parseAdvice(r.promo_advice),
    };
  }

  async upsertMetricDays(input: MetricDay[]): Promise<void> {
    // One row per day in a batch, the later winning: Postgres refuses to update a row twice in one
    // statement, and two keys can see the same RevenueCat project.
    const rows = [...new Map(input.map((r) => [`${r.app}\t${r.source}\t${r.metric}\t${r.day}`, r])).values()];
    // A batch is a few thousand rows at most (180 days of a dozen metrics); sent as one JSON
    // parameter in slices so no statement grows without bound.
    for (let i = 0; i < rows.length; i += 2000) {
      await this.sql.query(
        `insert into metric_days (app, source, metric, day, value, unit)
         select app, source, metric, day::date, value::numeric, unit
           from jsonb_to_recordset($1::text::jsonb)
             as t (app text, source text, metric text, day text, value text, unit text)
         on conflict (app, source, metric, day) do update set value = excluded.value, unit = excluded.unit`,
        [JSON.stringify(rows.slice(i, i + 2000).map((r) => ({ ...r, value: String(r.value) })))],
      );
    }
  }

  async loadMetricDays(from: string): Promise<MetricDay[]> {
    const rows = await this.sql.query(
      `select app, source, metric, to_char(day, 'YYYY-MM-DD') as day, value::text as value, unit
         from metric_days where day >= $1::date and source <> '${RATINGS_SOURCE}' order by day, app, source, metric`,
      [from],
    );
    return rows.map((r) => ({
      app: String(r.app),
      source: r.source as MetricSource,
      metric: r.metric as MetricName,
      day: String(r.day),
      value: Number(r.value),
      unit: String(r.unit),
    }));
  }

  async saveRatings(ratings: Rating[], countries: string[], day: string, at: Date): Promise<void> {
    await this.upsertMetricDays(ratingDays(ratings, day) as MetricDay[]);
    await this.sql.query(
      `insert into metric_reads (source, day, complete, read_at)
       select '${RATINGS_SOURCE}:' || c, $2::date, true, $3::timestamptz from jsonb_array_elements_text($1::text::jsonb) as c
       on conflict (source, day) do update set complete = true, read_at = excluded.read_at`,
      [JSON.stringify([...new Set(countries)]), day, ts(at)],
    );
  }

  async loadRatings(): Promise<Rating[]> {
    // The latest day of each app in each country; a country read later without the app (nobody
    // rated it there any more) cannot happen: Apple does not take ratings back.
    const rows = await this.sql.query(
      `select distinct on (app, metric) app, metric, value::text as value
         from metric_days where source = '${RATINGS_SOURCE}' order by app, metric, day desc`,
    );
    const by = new Map<string, { average?: number; count?: number }>();
    for (const r of rows) {
      const key = String(r.app);
      const e = by.get(key) ?? {};
      if (r.metric === 'rating_avg') e.average = Number(r.value);
      if (r.metric === 'rating_count') e.count = Number(r.value);
      by.set(key, e);
    }
    const out: Rating[] = [];
    for (const [key, e] of by) {
      const [app, country] = key.split('@');
      if (app && country && e.average !== undefined && e.count !== undefined) out.push({ app, country, average: e.average, count: e.count });
    }
    return out;
  }

  async ratingCountriesReadOn(day: string): Promise<Set<string>> {
    const rows = await this.sql.query(
      `select substr(source, ${RATINGS_SOURCE.length + 2}) as country from metric_reads where source like '${RATINGS_SOURCE}:%' and day = $1::date`,
      [day],
    );
    return new Set(rows.map((r) => String(r.country)));
  }

  async loadMetricReads(source: string): Promise<MetricRead[]> {
    const rows = await this.sql.query(
      `select to_char(day, 'YYYY-MM-DD') as day, complete, read_at from metric_reads where source = $1 order by day`,
      [source],
    );
    return rows.map((r) => ({ day: String(r.day), complete: Boolean(r.complete), readAt: must(r.read_at) }));
  }

  async markMetricReads(source: string, days: string[], complete: boolean, at: Date): Promise<void> {
    if (days.length === 0) return;
    await this.sql.query(
      `insert into metric_reads (source, day, complete, read_at)
       select $1, d::date, $3, $4::timestamptz from jsonb_array_elements_text($2::text::jsonb) as d
       on conflict (source, day) do update set complete = excluded.complete, read_at = excluded.read_at`,
      [source, JSON.stringify([...new Set(days)]), complete, ts(at)],
    );
  }

  async getSources(): Promise<SourceHealth[]> {
    const rows = await this.sql.query('select * from sources order by source');
    return rows.map((r) => ({
      source: r.source as SourceName,
      lastOkAt: date(r.last_ok_at),
      lastErrorAt: date(r.last_error_at),
      note: str(r.note),
    }));
  }

  async getPr(repo: string, number: number): Promise<PullRequest | null> {
    const [r] = await this.sql.query('select * from pull_requests where repo = $1 and number = $2', [repo, number]);
    return r ? toPr(r) : null;
  }

  async getRepo(fullName: string): Promise<Repo | null> {
    const [r] = await this.sql.query('select * from repos where full_name = $1', [fullName]);
    return r ? toRepo(r) : null;
  }

  async applyItemChanges(changes: ItemChanges, now: Date): Promise<void> {
    for (const d of changes.insert) await this.insertItem(d, now);
    for (const u of changes.update) await this.patchItem(u.id, u.patch);
  }

  private async insertItem(d: DesiredItem, now: Date): Promise<void> {
    // Two recomputes can race to the same conclusion; the second insert is simply dropped.
    await this.sql.query(
      `insert into items (key, kind, level, project_id, text, session_id, pr_repo, pr_number, repo, since, first_seen_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz)
       on conflict (key) where status <> 'resolved' do nothing`,
      [d.key, d.kind, d.level, d.projectId, d.text, d.sessionId, d.pr?.repo ?? null, d.pr?.number ?? null, d.repo, ts(d.since), ts(now)],
    );
  }

  async patchItem(id: string, patch: ItemPatch): Promise<void> {
    const cols = itemColumns(patch);
    if (Object.keys(cols).length === 0) return;
    const { sets, values } = assignments(cols, 1);
    await this.sql.query(`update items set ${sets.join(', ')} where id = $1`, [id, ...values]);
  }

  async claimNotify(itemIds: string[], now: Date): Promise<boolean> {
    if (itemIds.length === 0) return true;
    const free = `(notify_claimed_at is null or notify_claimed_at < $2::timestamptz - interval '2 minutes')`;
    const [r] = await this.sql.query(
      `with ids as (${IDS} as id),
            ok as (select count(*) = (select count(*) from ids) as all_free
                     from items where id in (select id from ids) and ${free}),
            upd as (update items set notify_claimed_at = $2::timestamptz
                     where id in (select id from ids) and (select all_free from ok) and ${free}
                 returning id)
       select count(*)::int as n from upd`,
      [JSON.stringify(itemIds), ts(now)],
    );
    return num(r?.n) === itemIds.length;
  }

  async releaseNotify(itemIds: string[]): Promise<void> {
    if (itemIds.length === 0) return;
    await this.sql.query(`update items set notify_claimed_at = null where id in (${IDS})`, [JSON.stringify(itemIds)]);
  }

  async markNotified(
    itemIds: string[],
    at: Date,
    messageId: number | null,
    textByItem: Record<string, string>,
  ): Promise<void> {
    for (const id of itemIds) {
      await this.sql.query(
        `update items set notified_at = $2::timestamptz, telegram_message_id = $3, notified_text = $4,
                notify_claimed_at = null where id = $1`,
        [id, ts(at), messageId, textByItem[id] ?? null],
      );
    }
  }

  async claimDigest(prev: Date | null, now: Date): Promise<boolean> {
    const rows = await this.sql.query(
      `update settings set last_digest_at = $2::timestamptz
        where id = 1 and last_digest_at is not distinct from $1::timestamptz returning id`,
      [ts(prev), ts(now)],
    );
    return rows.length > 0;
  }

  async saveReviews(reviews: Review[], now: Date): Promise<void> {
    for (const r of reviews) {
      await this.sql.query(
        `insert into reviews (id, app, project_id, rating, title, body, nickname, territory, created_at, fetched_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz)
         on conflict (id) do update set app = excluded.app, project_id = excluded.project_id, rating = excluded.rating,
           title = excluded.title, body = excluded.body, nickname = excluded.nickname, territory = excluded.territory,
           created_at = excluded.created_at, fetched_at = excluded.fetched_at`,
        [r.id, r.app, r.projectId, r.rating, r.title, r.body, r.nickname, r.territory, ts(r.createdAt), ts(now)],
      );
    }
  }

  async listReviews(opts: { status?: ReviewStatus; limit?: number } = {}): Promise<Review[]> {
    const rows = opts.status
      ? await this.sql.query('select * from reviews where status = $1 order by created_at desc, id limit $2', [opts.status, opts.limit ?? 500])
      : await this.sql.query('select * from reviews order by created_at desc, id limit $1', [opts.limit ?? 500]);
    return rows.map((r) => ({
      id: String(r.id),
      app: String(r.app),
      projectId: str(r.project_id),
      rating: num(r.rating),
      title: str(r.title),
      body: String(r.body),
      nickname: str(r.nickname),
      territory: str(r.territory),
      createdAt: must(r.created_at),
      status: r.status as ReviewStatus,
    }));
  }

  async setReviewStatus(id: string, status: ReviewStatus): Promise<boolean> {
    return (await this.sql.query('update reviews set status = $2 where id = $1 returning id', [id, status])).length > 0;
  }

  async saveApps(apps: AppRecord[], now: Date): Promise<void> {
    for (const a of apps) {
      await this.sql.query(
        `insert into apps (id, name, bundle_id, project_id, seen_at) values ($1, $2, $3, $4, $5::timestamptz)
         on conflict (id) do update set name = excluded.name, bundle_id = excluded.bundle_id,
           project_id = excluded.project_id, seen_at = excluded.seen_at`,
        [a.id, a.name, a.bundleId, a.projectId, ts(now)],
      );
    }
  }

  async listApps(): Promise<AppRecord[]> {
    return (await this.sql.query('select * from apps order by name, id')).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      bundleId: str(r.bundle_id),
      projectId: str(r.project_id),
    }));
  }

  async saveAppReleases(app: string, versions: Omit<AppVersion, 'stateSince'>[], builds: AppBuild[], now: Date): Promise<void> {
    const known = (await this.sql.query('select 1 from app_versions where app = $1 limit 1', [app])).length > 0;
    for (const v of versions) {
      await this.sql.query(
        `insert into app_versions (id, app, version, state, platform, created_at, build_number, build_uploaded_at, state_since, seen_at)
         values ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8::timestamptz, $9::timestamptz, $10::timestamptz)
         on conflict (id) do update set version = excluded.version, state = excluded.state, platform = excluded.platform,
           created_at = excluded.created_at, build_number = excluded.build_number, build_uploaded_at = excluded.build_uploaded_at,
           state_since = case when app_versions.state = excluded.state then app_versions.state_since else excluded.seen_at end,
           seen_at = excluded.seen_at`,
        [v.id, app, v.version, v.state, v.platform, ts(v.createdAt), v.buildNumber, ts(v.buildUploadedAt), known ? ts(now) : null, ts(now)],
      );
    }
    for (const b of builds) {
      await this.sql.query(
        `insert into app_builds (id, app, number, version, uploaded_at, processing, expired, expires_at, seen_at)
         values ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8::timestamptz, $9::timestamptz)
         on conflict (id) do update set number = excluded.number, version = excluded.version, uploaded_at = excluded.uploaded_at,
           processing = excluded.processing, expired = excluded.expired, expires_at = excluded.expires_at, seen_at = excluded.seen_at`,
        [b.id, app, b.number, b.version, ts(b.uploadedAt), b.processing, b.expired, ts(b.expiresAt), ts(now)],
      );
    }
  }

  async listAppVersions(): Promise<AppVersion[]> {
    return (await this.sql.query('select * from app_versions order by app, created_at desc, id')).map((r) => ({
      id: String(r.id),
      app: String(r.app),
      version: String(r.version),
      state: String(r.state),
      platform: str(r.platform),
      createdAt: must(r.created_at),
      buildNumber: str(r.build_number),
      buildUploadedAt: date(r.build_uploaded_at),
      stateSince: date(r.state_since),
    }));
  }

  async listAppBuilds(since: Date): Promise<AppBuild[]> {
    return (await this.sql.query('select * from app_builds where uploaded_at >= $1::timestamptz order by uploaded_at desc, id', [ts(since)])).map((r) => ({
      id: String(r.id),
      app: String(r.app),
      number: String(r.number),
      version: str(r.version),
      uploadedAt: must(r.uploaded_at),
      processing: str(r.processing),
      expired: r.expired === true,
      expiresAt: date(r.expires_at),
    }));
  }

  async claimWeekly(prev: Date | null, now: Date): Promise<boolean> {
    const rows = await this.sql.query(
      `update settings set last_weekly_at = $2::timestamptz
        where id = 1 and last_weekly_at is not distinct from $1::timestamptz returning id`,
      [ts(prev), ts(now)],
    );
    return rows.length > 0;
  }

  async patchSettings(patch: Partial<Settings>): Promise<void> {
    const cols = settingsColumns(patch);
    if (Object.keys(cols).length === 0) return;
    const { sets, values } = assignments(cols);
    await this.sql.query(`update settings set ${sets.join(', ')} where id = 1`, values);
  }

  async upsertPr(p: PullRequest): Promise<void> {
    await this.sql.query(
      `insert into pull_requests (repo, number, title, branch, head_sha, state, draft, mergeable, checks, opened_at, updated_at, session_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, $12)
       on conflict (repo, number) do update set
         title = excluded.title, branch = excluded.branch, head_sha = excluded.head_sha, state = excluded.state,
         draft = excluded.draft, mergeable = excluded.mergeable, checks = excluded.checks,
         opened_at = excluded.opened_at, updated_at = excluded.updated_at,
         -- A session found from a commit trailer meanwhile is never lost to a description without one.
         session_id = coalesce(excluded.session_id, pull_requests.session_id)`,
      [p.repo, p.number, p.title, p.branch, p.headSha, p.state, p.draft, p.mergeable, p.checks, ts(p.openedAt), ts(p.updatedAt), p.sessionId],
    );
  }

  async getRepoByGithubId(githubId: number): Promise<Repo | null> {
    const [r] = await this.sql.query('select * from repos where github_id = $1', [githubId]);
    return r ? toRepo(r) : null;
  }

  async setRepoGithubId(fullName: string, githubId: number): Promise<void> {
    await this.sql.query('update repos set github_id = $2 where full_name = $1 and github_id is distinct from $2', [fullName, githubId]);
  }

  async renameRepo(from: string, to: string): Promise<void> {
    if (from === to) return;
    // One DO block runs as one statement: a rename half done would leave a repository's rows split
    // between two names. A block takes no parameters, so the names go in as literals: GitHub's names
    // are letters, digits, `.`, `-` and `_`, checked here, and quoted all the same.
    for (const n of [from, to]) if (!/^[\w.-]+\/[\w.-]+$/.test(n)) throw new Error(`bad repository name: ${n}`);
    const lit = (s: string) => "'" + s.replace(/'/g, "''") + "'";
    await this.sql.exec(
      `do $wh_rename$
       declare
         o repos%rowtype;
         f text := ${lit(from)};
         t text := ${lit(to)};
       begin
         select * into o from repos where full_name = f for update;
         if not found then
           return;
         end if;
         -- The id moves with the name; free it first, it is unique.
         update repos set github_id = null where full_name = f;
         insert into repos (full_name, project_id, default_branch, docs_tree_sha, docs_dirty, docs_synced_at, github_id)
           values (t, o.project_id, o.default_branch, o.docs_tree_sha, true, o.docs_synced_at, o.github_id)
           on conflict (full_name) do update set project_id = excluded.project_id, github_id = excluded.github_id,
             docs_dirty = true;
         -- A row already under the new name wins; the old copy of it goes.
         delete from pull_requests x where x.repo = f
           and exists (select 1 from pull_requests n where n.repo = t and n.number = x.number);
         update pull_requests set repo = t where repo = f;
         -- Items keep their identity (and their Telegram message) under the new name; a live item the
         -- new name already has wins over the old one.
         update items x set status = 'resolved', resolved_at = now()
           where x.repo = f and x.status <> 'resolved'
             and exists (select 1 from items n where n.status <> 'resolved' and n.key = replace(x.key, f, t) and n.id <> x.id);
         update items set key = replace(key, f, t), repo = t where repo = f;
         update items set pr_repo = t where pr_repo = f;
         delete from project_docs d where d.repo = f
           and exists (select 1 from project_docs n where n.repo = t and n.path = d.path);
         update project_docs set repo = t where repo = f;
         -- Closed tasks are keyed by the name too; a row the new name already has wins.
         delete from closed_tasks x where x.repo = f
           and exists (select 1 from closed_tasks n where n.repo = t and n.id = x.id);
         update closed_tasks set repo = t where repo = f;
         delete from repos where full_name = f;
       end $wh_rename$;`,
    );
  }

  async ensureRepo(fullName: string, defaultBranch: string, projectName: string): Promise<Repo> {
    const existing = await this.getRepo(fullName);
    if (existing) {
      if (existing.defaultBranch !== defaultBranch) {
        await this.sql.query('update repos set default_branch = $2 where full_name = $1', [fullName, defaultBranch]);
      }
      return { ...existing, defaultBranch };
    }
    const [p] = await this.sql.query('insert into projects (name) values ($1) returning id', [projectName]);
    const projectId = String(p?.id);
    await this.sql.query(
      'insert into repos (full_name, project_id, default_branch) values ($1, $2, $3) on conflict (full_name) do nothing',
      [fullName, projectId, defaultBranch],
    );
    return (await this.getRepo(fullName)) as Repo;
  }

  async renameProject(id: string, name: string): Promise<void> {
    await this.sql.query('update projects set name = $2 where id = $1', [id, name]);
  }

  async moveRepo(fullName: string, projectId: string): Promise<void> {
    const repo = await this.getRepo(fullName);
    if (!repo || repo.projectId === projectId) return;
    await this.sql.query('update repos set project_id = $2 where full_name = $1', [fullName, projectId]);
    const [left] = await this.sql.query('select count(*)::int as n from repos where project_id = $1', [repo.projectId]);
    if (num(left?.n) > 0) return;
    // The old project is empty: what belonged to it follows the repository.
    await this.sql.query('update items set project_id = $2 where project_id = $1', [repo.projectId, projectId]);
    await this.sql.query('delete from projects where id = $1', [repo.projectId]);
  }

  async listDocs(opts: { bodies?: boolean } = {}): Promise<ProjectDoc[]> {
    // Without bodies a text keeps only the rule numbers it cites ("DOC-2 REL-7"): the board counts
    // the departures from the standard that audit tasks record (lib/domain/standard.ts).
    const cited = `coalesce((select string_agg(distinct m[1], ' ') from regexp_matches(body, '\\m((?:PRJ|DOC|SES|CI|SEC|REL|DES|AUD)-[0-9]+)\\M', 'g') as m), '')`;
    const cols = opts.bodies === false ? `repo, path, kind, doc_id, title, status, fields, ${cited} as body, blob_sha` : '*';
    return (await this.sql.query(`select ${cols} from project_docs order by repo, path`)).map(toDoc);
  }

  async listRepoDocs(repo: string): Promise<ProjectDoc[]> {
    return (await this.sql.query('select * from project_docs where repo = $1 order by path', [repo])).map(toDoc);
  }

  async replaceRepoDocs(repo: string, docs: ProjectDoc[], treeSha: string, now: Date): Promise<void> {
    // One statement, so a reader never sees half a repository.
    await this.sql.query(
      `with incoming as (
         select * from jsonb_to_recordset($2::text::jsonb)
           as x(path text, kind text, doc_id text, title text, status text, fields jsonb, body text, blob_sha text)
       ), gone as (
         delete from project_docs d where d.repo = $1 and not exists (select 1 from incoming i where i.path = d.path)
       ), put as (
         insert into project_docs (repo, path, kind, doc_id, title, status, fields, body, blob_sha)
         select $1, path, kind, doc_id, title, status, coalesce(fields, '{}'::jsonb), coalesce(body, ''), blob_sha from incoming
         on conflict (repo, path) do update set kind = excluded.kind, doc_id = excluded.doc_id, title = excluded.title,
           status = excluded.status, fields = excluded.fields, body = excluded.body, blob_sha = excluded.blob_sha
       )
       update repos set docs_tree_sha = $3, docs_dirty = false, docs_synced_at = $4::timestamptz where full_name = $1`,
      [
        repo,
        JSON.stringify(
          docs.map((d) => ({
            path: d.path, kind: d.kind, doc_id: d.id, title: d.title, status: d.status, fields: d.fields, body: d.body, blob_sha: d.blobSha,
          })),
        ),
        treeSha,
        ts(now),
      ],
    );
  }

  async markDocsDirty(repo: string, dirty = true): Promise<void> {
    await this.sql.query('update repos set docs_dirty = $2 where full_name = $1', [repo, dirty]);
  }

  async listDocsState(): Promise<DocsState[]> {
    const rows = await this.sql.query(
      'select full_name, default_branch, docs_tree_sha, docs_dirty, docs_synced_at, standard from repos order by full_name',
    );
    return rows.map((r) => ({
      repo: String(r.full_name),
      defaultBranch: String(r.default_branch),
      treeSha: r.docs_tree_sha == null ? null : String(r.docs_tree_sha),
      dirty: r.docs_dirty === true,
      syncedAt: r.docs_synced_at == null ? null : new Date(r.docs_synced_at as string),
      standard: r.standard == null ? null : ((typeof r.standard === 'string' ? JSON.parse(r.standard) : r.standard) as RepoStandard),
    }));
  }

  async recordClosedTasks(repo: string, tasks: ClosedTask[], now: Date): Promise<void> {
    for (const t of tasks) {
      await this.sql.query(
        `insert into closed_tasks (repo, id, title, status, pr, closed_at) values ($1, $2, $3, $4, $5, $6::timestamptz)
         on conflict (repo, id) do update set title = excluded.title, status = excluded.status, pr = excluded.pr, closed_at = excluded.closed_at`,
        [repo, t.id, t.title, t.status, t.pr, ts(now)],
      );
    }
  }

  async listClosedTasks(since: Date): Promise<(ClosedTask & { repo: string; closedAt: Date })[]> {
    const rows = await this.sql.query('select * from closed_tasks where closed_at >= $1::timestamptz order by closed_at, repo, id', [ts(since)]);
    return rows.map((r) => ({
      repo: String(r.repo),
      id: String(r.id),
      title: str(r.title),
      status: str(r.status),
      pr: r.pr == null ? null : num(r.pr),
      closedAt: must(r.closed_at),
    }));
  }

  async listMergedPrs(since: Date): Promise<PullRequest[]> {
    const rows = await this.sql.query(
      `select * from pull_requests where state = 'merged' and updated_at >= $1::timestamptz order by updated_at, repo, number`,
      [ts(since)],
    );
    return rows.map(toPr);
  }

  async saveRepoStandard(repo: string, standard: RepoStandard): Promise<void> {
    await this.sql.query('update repos set standard = $2::text::jsonb where full_name = $1', [repo, JSON.stringify(standard)]);
  }

  async touchSource(source: SourceName, at: Date, ok: boolean, note: string | null = null): Promise<void> {
    const col = ok ? 'last_ok_at' : 'last_error_at';
    await this.sql.query(
      `insert into sources (source, ${col}, note) values ($1, $2::timestamptz, $3)
       on conflict (source) do update set ${col} = excluded.${col}, note = excluded.note`,
      [source, ts(at), note],
    );
  }

  async recordEvent(source: SourceName, deliveryId: string, payload: unknown, now: Date): Promise<'new' | 'duplicate'> {
    const rows = await this.sql.query(
      `insert into events (source, delivery_id, payload, received_at) values ($1, $2, $3::text::jsonb, $4::timestamptz)
       on conflict (source, delivery_id) do nothing returning delivery_id`,
      [source, deliveryId, JSON.stringify(payload ?? null), ts(now)],
    );
    return rows.length > 0 ? 'new' : 'duplicate';
  }

  async forgetEvent(source: SourceName, deliveryId: string): Promise<void> {
    await this.sql.query('delete from events where source = $1 and delivery_id = $2', [source, deliveryId]);
  }

  async pruneEvents(olderThan: Date): Promise<void> {
    await this.sql.query('delete from events where received_at < $1::timestamptz', [ts(olderThan)]);
  }
}
