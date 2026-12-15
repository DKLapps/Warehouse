import { addDays, type MetricDay, type MetricName } from '@/lib/domain/metrics';
import { SourceError } from './jwt';

/**
 * PostHog: what people do inside the app, per project and day. One HogQL query per project over
 * the events the owner's apps send (`docs/setup.md`, «PostHog»): opens, installs, finished
 * onboarding, the paywall seen, errors; and one for retention, by the day of install. A personal API key with Query: Read and Project: Read.
 */

export interface PostHogConfig {
  key: string;
  host: string;
}

export function posthogConfig(env: Record<string, string | undefined>): PostHogConfig | null {
  const key = env.POSTHOG_API_KEY?.trim() ?? '';
  const host = (env.POSTHOG_HOST?.trim() || 'https://us.posthog.com').replace(/\/+$/, '');
  return key ? { key, host } : null;
}

/** The query's columns after the day, in order, and the metric each one is. */
const COLUMNS: MetricName[] = ['app_active', 'app_new_users', 'app_onboarded', 'app_paywall', 'app_errors'];

/** Days `from` to `to` (inclusive, UTC). Event names are the standard (`docs/setup.md`, «PostHog»). */
export function dailyQuery(from: string, to: string): string {
  return `select toString(toDate(timestamp)) as day,
  uniqIf(person_id, event = 'Application Opened'),
  countIf(event = 'Application Installed'),
  uniqIf(person_id, event = 'onboarding_done'),
  uniqIf(person_id, event = 'paywall'),
  countIf(event = 'app_error')
from events
where timestamp >= toDateTime('${from} 00:00:00') and timestamp < toDateTime('${addDays(to, 1)} 00:00:00')
group by day
order by day`;
}

/** Retention's columns after the cohort day, in order: installs of the day, back on day 1, 7, 30. */
const RETENTION: MetricName[] = ['app_cohort', 'app_d1', 'app_d7', 'app_d30'];
/** Cohorts are read again this far back, so their day 30 comes in when it happens. */
export const RETENTION_DAYS = 37;

/**
 * Cohorts by the day of their install (`Application Installed`) from `from` to `to`, and how many
 * of each opened the app (`Application Opened`) on the 1st, 7th and 30th day after it (UTC).
 * A day not reached yet counts nobody: the summary only uses cohorts old enough.
 */
export function retentionQuery(from: string, to: string): string {
  return `select toString(d0) as day, count(),
  countIf(has(days, addDays(d0, 1))),
  countIf(has(days, addDays(d0, 7))),
  countIf(has(days, addDays(d0, 30)))
from (
  select person_id,
    minIf(toDate(timestamp), event = 'Application Installed') as d0,
    groupUniqArrayIf(toDate(timestamp), event = 'Application Opened') as days
  from events
  where timestamp >= toDateTime('${from} 00:00:00') and timestamp < toDateTime('${addDays(to, 1)} 00:00:00')
    and event in ('Application Installed', 'Application Opened')
  group by person_id
  having countIf(event = 'Application Installed') > 0 and d0 >= toDate('${from}')
)
group by d0
order by d0`;
}

/** Rows of `day, n, n, …` as days of `metrics`, for the project `ph:<id>`. */
function parseRows(body: unknown, project: string, metrics: MetricName[]): MetricDay[] {
  const rows = ((body as { results?: unknown[] })?.results ?? []) as unknown[];
  const out: MetricDay[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || typeof r[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r[0])) continue;
    metrics.forEach((metric, i) => {
      const value = Number(r[i + 1]);
      if (Number.isFinite(value)) out.push({ app: `ph:${project}`, source: 'posthog', metric, day: r[0] as string, value, unit: 'count' });
    });
  }
  return out;
}

export const parseRetention = (body: unknown, project: string): MetricDay[] => parseRows(body, project, RETENTION);

/** The query's rows as days of the project `ph:<id>`. */
export function parseDaily(body: unknown, project: string): MetricDay[] {
  return parseRows(body, project, COLUMNS);
}

/** Every project the key sees, with its days `from` to `to`. */
export async function fetchPostHog(
  cfg: PostHogConfig,
  from: string,
  to: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ project: { id: string; name: string }; days: MetricDay[] }[]> {
  const call = async (path: string, init?: RequestInit) => {
    const res = await fetchFn(`${cfg.host}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${cfg.key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new SourceError(res.status, `PostHog ${path.replace(/projects\/\d+/, 'projects/…')}`);
    return res.json() as Promise<unknown>;
  };
  const list = (await call('/api/projects/')) as { results?: { id?: unknown; name?: unknown }[] };
  const out: { project: { id: string; name: string }; days: MetricDay[] }[] = [];
  for (const p of list.results ?? []) {
    if (p.id == null) continue;
    const project = { id: String(p.id), name: String(p.name ?? p.id) };
    const body = await call(`/api/projects/${encodeURIComponent(project.id)}/query/`, {
      method: 'POST',
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query: dailyQuery(from, to) }, name: 'warehouse daily' }),
    });
    const from30 = addDays(to, -RETENTION_DAYS);
    const cohorts = await call(`/api/projects/${encodeURIComponent(project.id)}/query/`, {
      method: 'POST',
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query: retentionQuery(from < from30 ? from : from30, to) }, name: 'warehouse retention' }),
    });
    out.push({ project, days: [...parseDaily(body, project.id), ...parseRetention(cohorts, project.id)] });
  }
  return out;
}
