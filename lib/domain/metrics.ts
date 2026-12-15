import { plural } from '@/components/format';

/**
 * Metrics: the numbers each source gives per app and day, and what the page, the signals and the
 * morning digest make of them. Pure functions; the store keeps `MetricDay` rows, one per app,
 * source, metric and day.
 */

export type MetricSource = 'revenuecat' | 'appstore_sales' | 'apple_ads' | 'posthog';
export type MetricName =
  | 'installs'
  | 'redownloads'
  | 'ad_impressions'
  | 'ad_taps'
  | 'ad_installs'
  | 'ad_spend'
  | 'trials_new'
  | 'paid_new'
  | 'actives'
  | 'mrr'
  | 'revenue_net'
  | 'revenue_gross'
  // PostHog, per project: people who opened the app, installs, finished onboarding, saw the paywall, errors.
  | 'app_active'
  | 'app_new_users'
  | 'app_onboarded'
  | 'app_paywall'
  | 'app_errors'
  // PostHog, per day of install: the installs of the day, and how many opened the app on day 1, 7, 30.
  | 'app_cohort'
  | 'app_d1'
  | 'app_d7'
  | 'app_d30';

export const METRIC_SOURCES: MetricSource[] = ['revenuecat', 'appstore_sales', 'apple_ads', 'posthog'];

export interface MetricDay {
  /** App Store id of the app (digits), `rc:<RevenueCat project id>` or `ph:<PostHog project id>`. */
  app: string;
  source: MetricSource;
  metric: MetricName;
  /** YYYY-MM-DD, UTC. */
  day: string;
  value: number;
  /** `count`, or an ISO currency code. */
  unit: string;
}

/** A day a source has read: complete, or pending because the source has not published it yet. */
export interface MetricRead {
  day: string;
  complete: boolean;
  readAt: Date;
}

export interface Money {
  amount: number;
  currency: string;
}

export interface KPI<T = number | Money> {
  /** Null: the product has no source for this number. */
  value: T | null;
  previous: T | null;
  /** Share of change, 0.12 = +12 %; 'new' when there was nothing before; null when nothing either time. */
  change: number | 'new' | null;
}

export interface ProductMetrics {
  projectId: string | null;
  name: string;
  sources: MetricSource[];
  installs: KPI<number>;
  redownloads: KPI<number>;
  adImpressions: KPI<number>;
  adTaps: KPI<number>;
  adInstalls: KPI<number>;
  trials: KPI<number>;
  paid: KPI<number>;
  actives: KPI<number>;
  mrr: KPI<Money>;
  revenue: KPI<Money> & { net: boolean };
  adSpend: KPI<Money>;
  costPerInstall: Money | null;
  costPerTrial: Money | null;
  /** Ad spend over new paid subscriptions: what a paying user cost. */
  costPerPaid: Money | null;
  /** Revenue over ad spend, both of the period and in one currency; null without spend. */
  roas: KPI<number>;
  /** Taps over impressions, ad installs over taps, trials over installs, paid over trials. */
  tapRate: number | null;
  tapToInstall: number | null;
  installToTrial: number | null;
  trialToPaid: number | null;
  /** PostHog: people who opened the app, on average per day of the period. */
  appActive: KPI<number>;
  appNewUsers: KPI<number>;
  appOnboarded: KPI<number>;
  appPaywall: KPI<number>;
  appErrors: KPI<number>;
  /** Shares of PostHog's new users who finished onboarding and who saw the paywall. */
  onboardRate: number | null;
  paywallRate: number | null;
  /**
   * PostHog: the share of a period's installs that opened the app again on day 1, 7 and 30. Each
   * counts the cohorts old enough: day 30 over the installs of the period that ended 30 days
   * before the data's last day. Null without installs in such a period.
   */
  retention: { d1: KPI<number>; d7: KPI<number>; d30: KPI<number> };
  daily: { day: string; installs: number; adInstalls: number; trials: number; paid: number; adSpend: number; revenue: number; appActive: number }[];
  dataUntil: Partial<Record<MetricSource, string>>;
}

/**
 * RevenueCat and PostHog projects as the settings know them: the name the service gives, and the
 * project chosen for it. RevenueCat's are keyed by their id, PostHog's by `ph:<id>`.
 */
export type RevenueCatProjects = Record<string, { name: string; projectId: string | null }>;

export type Owner = (app: string) => { projectId: string | null; name: string };

const NO_PROJECT = 'Без проекта';
/** How far behind a source may be and still be compared over its own last days. */
const MAX_LAG_DAYS = 2;

/**
 * Who owns an app, from what the service already knows: the store link in each repository's
 * passport (`links.store` in docs/project.md) and the project the repository belongs to.
 */
export function ownerFromDocs(
  projects: { id: string; name: string }[],
  repos: { fullName: string; projectId: string }[],
  docs: { repo: string; kind: string; fields: Record<string, unknown> }[],
  rcProjects: RevenueCatProjects,
  apps: TeamApp[] = [],
): Owner {
  const projectOfRepo = new Map(repos.map((r) => [r.fullName, r.projectId]));
  const storeOf = new Map<string, string>();
  for (const d of docs) {
    if (d.kind !== 'project') continue;
    const links = d.fields.links;
    const store = links && typeof links === 'object' ? (links as Record<string, unknown>).store : undefined;
    const projectId = projectOfRepo.get(d.repo);
    if (typeof store === 'string' && projectId && !storeOf.has(projectId)) storeOf.set(projectId, store);
  }
  return appOwner(
    projects.map((p) => ({ id: p.id, name: p.name, storeUrl: storeOf.get(p.id) ?? null })),
    rcProjects,
    apps,
  );
}
const DAY = 86_400_000;

/** YYYY-MM-DD of a moment, UTC. */
export const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY));

/** The App Store id a store link carries: the number after `/id`. */
export const storeAppId = (url: string | null): string | null => url?.match(/\/id(\d+)/)?.[1] ?? null;

/** An app of the App Store team as the releases read it, with the project it was matched to. */
export type TeamApp = { id: string; name: string; projectId: string | null };

export function appOwner(
  projects: { id: string; name: string; storeUrl: string | null }[],
  rcProjects: RevenueCatProjects,
  apps: TeamApp[] = [],
): Owner {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byApp = new Map<string, { id: string; name: string }>();
  for (const a of apps) {
    const p = a.projectId ? byId.get(a.projectId) : undefined;
    if (p) byApp.set(a.id, p);
  }
  // The passport's store link is the owner's own word: it wins over the team's match.
  for (const p of projects) {
    const id = storeAppId(p.storeUrl);
    if (id) byApp.set(id, p);
  }
  const appName = new Map(apps.map((a) => [a.id, a.name]));
  const byName = new Map(projects.map((p) => [p.name.toLowerCase(), p]));
  return (app) => {
    let p: { id: string; name: string } | undefined;
    const external = app.startsWith('rc:') || app.startsWith('ph:');
    if (external) {
      const rc = app.startsWith('rc:') ? rcProjects[app.slice(3)] : rcProjects[app];
      // RevenueCat projects are often named after the App Store title: «Tenra: Budget, …» is Tenra.
      const short = rc?.name.split(/[:–—]| - /)[0]?.trim().toLowerCase();
      p = rc
        ? ((rc.projectId ? byId.get(rc.projectId) : undefined) ?? byName.get(rc.name.toLowerCase()) ?? (short ? byName.get(short) : undefined))
        : undefined;
    } else {
      p = byApp.get(app);
    }
    if (p) return { projectId: p.id, name: p.name };
    // An app with no project is shown under its own name, when the service knows it.
    const own = app.startsWith('rc:') ? rcProjects[app.slice(3)]?.name : app.startsWith('ph:') ? rcProjects[app]?.name : appName.get(app);
    return { projectId: null, name: own ?? NO_PROJECT };
  };
}

function change(now: number | null, before: number | null): number | 'new' | null {
  if (now === null || before === null) return null;
  if (before === 0) return now === 0 ? null : 'new';
  return now / before - 1;
}

const kpi = (now: number | null, before: number | null): KPI<number> => ({ value: now, previous: before, change: change(now, before) });

function moneyKpi(now: number | null, before: number | null, currency: string): KPI<Money> {
  const m = (v: number | null) => (v === null ? null : { amount: v, currency });
  return { value: m(now), previous: m(before), change: change(now, before) };
}

/** Counts and sums are added up over the period; actives and MRR are what the last day says. */
const LEVELS = new Set<MetricName>(['actives', 'mrr']);

/**
 * Every product over the period that ends yesterday, compared with the one before. `readUntil` is
 * the last day each source has read for the whole account (App Store sales have no row on a day
 * without downloads): when given, it is the source's «data until» and sets its lag.
 */
export type Period = 7 | 30 | 90;
export const PERIODS: Period[] = [7, 30, 90];

export function summarize(
  rows: MetricDay[],
  owner: Owner,
  days: Period,
  today: Date,
  readUntil: Partial<Record<MetricSource, string>> = {},
): ProductMetrics[] {
  const end = addDays(isoDay(today), -1);
  const start = addDays(end, -(days - 1));
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(days - 1));

  const groups = new Map<string, { projectId: string | null; name: string; rows: MetricDay[] }>();
  for (const r of rows) {
    // An app without a project is a product of its own: its numbers never mix with another app's.
    const o = owner(r.app);
    const key = o.projectId ?? `app:${r.app}`;
    const g = groups.get(key) ?? { ...o, rows: [] };
    groups.set(key, g);
    g.rows.push(r);
  }

  const out: ProductMetrics[] = [];
  for (const g of groups.values()) {
    const sources = METRIC_SOURCES.filter((s) => g.rows.some((r) => r.source === s));
    const has = (s: MetricSource) => sources.includes(s);
    // A source a day or two behind (Apple publishes sales the next morning in California) is
    // compared over equal periods ending at its last day; longer silence counts as nothing.
    const lastOf = (s: MetricSource): string | undefined => {
      const read = readUntil[s];
      if (read) return read < end ? read : end;
      return g.rows.filter((r) => r.source === s && r.day <= end).map((r) => r.day).sort().at(-1);
    };
    const lag = new Map<MetricSource, number>();
    for (const s of sources) {
      const last = lastOf(s);
      const behind = last ? Math.round((Date.parse(end) - Date.parse(last)) / DAY) : 0;
      lag.set(s, behind >= 1 && behind <= MAX_LAG_DAYS ? behind : 0);
    }
    const within = (from: string, to: string) =>
      g.rows.filter((r) => {
        const shift = lag.get(r.source) ?? 0;
        return r.day >= addDays(from, -shift) && r.day <= addDays(to, -shift);
      });
    const cur = within(start, end);
    const prev = within(prevStart, prevEnd);

    const total = (set: MetricDay[], m: MetricName): number => set.filter((r) => r.metric === m).reduce((a, r) => a + r.value, 0);
    // A level is each app's last day in the period, added up over the product's apps.
    const level = (set: MetricDay[], m: MetricName): number => {
      const last = new Map<string, MetricDay>();
      for (const r of set) {
        if (r.metric !== m) continue;
        const seen = last.get(r.app);
        if (!seen || r.day > seen.day) last.set(r.app, r);
      }
      return [...last.values()].reduce((a, r) => a + r.value, 0);
    };
    const pick = (set: MetricDay[], m: MetricName) => (LEVELS.has(m) ? level(set, m) : total(set, m));
    const metricOf = (s: MetricSource, m: MetricName) => kpi(has(s) ? pick(cur, m) : null, has(s) ? pick(prev, m) : null);
    const unitOf = (m: MetricName) => g.rows.find((r) => r.metric === m)?.unit ?? 'USD';
    const moneyOf = (s: MetricSource, m: MetricName) => {
      const k = metricOf(s, m);
      return moneyKpi(k.value, k.previous, unitOf(m));
    };

    const installs = metricOf('appstore_sales', 'installs');
    const adInstalls = metricOf('apple_ads', 'ad_installs');
    const trials = metricOf('revenuecat', 'trials_new');
    const adSpend = moneyOf('apple_ads', 'ad_spend');
    const net = g.rows.some((r) => r.metric === 'revenue_net');
    const revenue = { ...moneyOf('revenuecat', net ? 'revenue_net' : 'revenue_gross'), net };

    const per = (spend: Money | null, n: number | null): Money | null =>
      spend && n ? { amount: spend.amount / n, currency: spend.currency } : null;
    const share = (part: number | null, whole: number | null): number | null => (part !== null && whole ? part / whole : null);
    const ratio = (rev: Money | null, spend: Money | null): number | null =>
      rev && spend && spend.amount > 0 && rev.currency === spend.currency ? rev.amount / spend.amount : null;
    const roasNow = has('revenuecat') ? ratio(revenue.value, adSpend.value) : null;
    const roasBefore = has('revenuecat') ? ratio(revenue.previous, adSpend.previous) : null;
    const adImpressions = metricOf('apple_ads', 'ad_impressions');
    const adTaps = metricOf('apple_ads', 'ad_taps');
    const paid = metricOf('revenuecat', 'paid_new');
    const appNewUsers = metricOf('posthog', 'app_new_users');
    const appOnboarded = metricOf('posthog', 'app_onboarded');
    const appPaywall = metricOf('posthog', 'app_paywall');
    // Active users are not added up over days: the period shows the average day.
    const active = metricOf('posthog', 'app_active');
    const avg = (v: number | null) => (v === null ? null : Math.round((v / days) * 10) / 10);
    const appActive = kpi(avg(active.value), avg(active.previous));

    const daily: ProductMetrics['daily'] = [];
    for (let day = start; day <= end; day = addDays(day, 1)) {
      const of = (m: MetricName) => g.rows.filter((r) => r.day === day && r.metric === m).reduce((a, r) => a + r.value, 0);
      daily.push({
        day,
        installs: of('installs'),
        adInstalls: of('ad_installs'),
        trials: of('trials_new'),
        paid: of('paid_new'),
        adSpend: of('ad_spend'),
        revenue: of(net ? 'revenue_net' : 'revenue_gross'),
        appActive: of('app_active'),
      });
    }

    // Retention by cohorts: a cohort counts once its day N has passed.
    const phLast = lastOf('posthog') ?? end;
    const cohortRate = (n: number, shift: number): number | null => {
      const to = addDays(phLast, -n - shift);
      const from = addDays(to, -(days - 1));
      let cohort = 0;
      let back = 0;
      for (const r of g.rows) {
        if (r.day < from || r.day > to) continue;
        if (r.metric === 'app_cohort') cohort += r.value;
        else if (r.metric === `app_d${n}`) back += r.value;
      }
      return cohort > 0 ? back / cohort : null;
    };
    const retained = (n: number) => kpi(has('posthog') ? cohortRate(n, 0) : null, has('posthog') ? cohortRate(n, days) : null);
    const retention = { d1: retained(1), d7: retained(7), d30: retained(30) };

    const dataUntil: Partial<Record<MetricSource, string>> = {};
    for (const s of sources) {
      const last = lastOf(s);
      if (last) dataUntil[s] = last;
    }

    out.push({
      projectId: g.projectId,
      name: g.name,
      sources,
      installs,
      redownloads: metricOf('appstore_sales', 'redownloads'),
      adImpressions,
      adTaps,
      adInstalls,
      trials,
      paid,
      actives: metricOf('revenuecat', 'actives'),
      mrr: moneyOf('revenuecat', 'mrr'),
      revenue,
      adSpend,
      costPerInstall: per(adSpend.value, adInstalls.value),
      costPerTrial: has('revenuecat') ? per(adSpend.value, trials.value) : null,
      costPerPaid: has('revenuecat') ? per(adSpend.value, paid.value) : null,
      roas: kpi(roasNow, roasBefore),
      tapRate: has('apple_ads') ? share(adTaps.value, adImpressions.value) : null,
      tapToInstall: has('apple_ads') ? share(adInstalls.value, adTaps.value) : null,
      installToTrial: installs.value && trials.value !== null ? trials.value / installs.value : null,
      trialToPaid: has('revenuecat') ? share(paid.value, trials.value) : null,
      appActive,
      appNewUsers,
      appOnboarded,
      appPaywall,
      appErrors: metricOf('posthog', 'app_errors'),
      onboardRate: has('posthog') ? share(appOnboarded.value, appNewUsers.value) : null,
      paywallRate: has('posthog') ? share(appPaywall.value, appNewUsers.value) : null,
      retention,
      daily,
      dataUntil,
    });
  }
  return out.sort((a, b) => (b.installs.value ?? 0) - (a.installs.value ?? 0));
}

/** Fewer trials than this in the week say too little about their price to raise a signal. */
const ALERT_MIN_TRIALS = 3;

/** Products whose trial over the last 7 days cost more than the limit. `products` is a 7-day summary. */
export function trialCostAlerts(products: ProductMetrics[], limit: number): { projectId: string | null; name: string; cost: Money }[] {
  return products
    .filter((p) => p.costPerTrial && (p.trials.value ?? 0) >= ALERT_MIN_TRIALS && p.costPerTrial.amount > limit)
    .map((p) => ({ projectId: p.projectId, name: p.name, cost: p.costPerTrial as Money }));
}

/** «$9», «$20,7», «1 500 KZT». */
/** What the period earned after paying for ads: revenue less ad spend, in one currency; null without ads. */
export function adResult(p: { revenue: { value: Money | null }; adSpend: { value: Money | null } }): Money | null {
  const spend = p.adSpend.value;
  if (!spend) return null;
  const revenue = p.revenue.value ?? { amount: 0, currency: spend.currency };
  if (revenue.currency !== spend.currency) return null;
  return { amount: Math.round((revenue.amount - spend.amount) * 100) / 100, currency: spend.currency };
}

export function formatMoney(m: Money): string {
  const n = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: Math.abs(m.amount) < 100 ? 2 : 0 }).format(m.amount);
  return m.currency === 'USD' ? `$${n.replace(/\s/g, ' ')}` : `${n.replace(/\s/g, ' ')} ${m.currency}`;
}

const shortDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * The morning digest's numbers: a line per product for yesterday. App Store publishes a day's sales
 * by the next morning in California, after the digest; a product whose sales for yesterday are not
 * there yet gets the day before, named.
 */
export function digestLines(rows: MetricDay[], owner: Owner, today: Date): string[] {
  const yesterday = addDays(isoDay(today), -1);
  const before = addDays(yesterday, -1);
  const groups = new Map<string, { name: string; rows: MetricDay[] }>();
  for (const r of rows) {
    if (r.day !== yesterday && r.day !== before) continue;
    const o = owner(r.app);
    const key = o.projectId ?? `app:${r.app}`;
    const g = groups.get(key) ?? { name: o.name, rows: [] };
    groups.set(key, g);
    g.rows.push(r);
  }

  const lines: string[] = [];
  for (const g of groups.values()) {
    const sales = g.rows.some((r) => r.source === 'appstore_sales');
    const day = !sales || g.rows.some((r) => r.source === 'appstore_sales' && r.day === yesterday) ? yesterday : before;
    const of = (m: MetricName) => g.rows.filter((r) => r.day === day && r.metric === m);
    const sum = (m: MetricName) => of(m).reduce((a, r) => a + r.value, 0);
    const has = (s: MetricSource) => g.rows.some((r) => r.source === s && r.day === day);

    const parts: string[] = [];
    if (has('appstore_sales')) parts.push(plural(sum('installs'), ['установка', 'установки', 'установок']));
    if (has('revenuecat')) parts.push(plural(sum('trials_new'), ['пробный', 'пробных', 'пробных']));
    if (has('apple_ads')) parts.push(`реклама ${formatMoney({ amount: sum('ad_spend'), currency: of('ad_spend')[0]?.unit ?? 'USD' })}`);
    if (parts.length === 0) continue;
    lines.push(`${g.name}${day === yesterday ? '' : `, ${shortDate(day)}`}: ${parts.join(', ')}`);
  }
  return lines;
}
