/**
 * App ratings: the stars and how many people gave them, per app and per App Store country.
 * App Store Connect does not give them; Apple's public lookup does, one country a request
 * (`lib/metrics/ratings.ts`). They are kept as metric days of source `appstore_ratings`, the app
 * written `<id>@<country>`, so the history stays without a table of its own.
 */
import type { AppRecord } from './releases';

export interface Rating {
  /** The App Store id of the app. */
  app: string;
  /** Lowercase storefront code, `us`. */
  country: string;
  average: number;
  count: number;
}

export interface AppRatings {
  app: string;
  name: string;
  projectId: string | null;
  /** Over every country, weighed by its count; null when nobody rated the app. */
  average: number | null;
  count: number;
  countries: { country: string; average: number; count: number }[];
}

/** The App Store's storefronts, the ones with most iPhones first so a short day still reads them. */
export const STOREFRONTS = [
  'us', 'cn', 'jp', 'gb', 'de', 'fr', 'kr', 'ca', 'au', 'ru', 'kz', 'it', 'es', 'br', 'mx', 'in', 'nl', 'tr', 'tw', 'hk',
  'se', 'ch', 'pl', 'sa', 'ae', 'id', 'th', 'vn', 'ph', 'my', 'sg', 'be', 'at', 'no', 'dk', 'fi', 'ie', 'pt', 'cz', 'il',
  'ua', 'uz', 'by', 'kg', 'az', 'am', 'ge', 'tj', 'tm', 'mn', 'nz', 'za', 'eg', 'ar', 'cl', 'co', 'pe', 'ro', 'hu', 'gr',
  'sk', 'bg', 'hr', 'si', 'rs', 'lt', 'lv', 'ee', 'md', 'kw', 'qa', 'bh', 'om', 'jo', 'lb', 'iq', 'pk', 'bd', 'lk', 'np',
  'ng', 'ke', 'gh', 'ma', 'dz', 'tn', 'ly', 'uy', 'py', 'bo', 'ec', 've', 'cr', 'pa', 'gt', 'hn', 'sv', 'ni', 'do', 'jm',
  'tt', 'bs', 'bb', 'bz', 'ag', 'ai', 'bm', 'ky', 'dm', 'gd', 'kn', 'lc', 'vc', 'ms', 'tc', 'vg', 'gy', 'sr', 'is', 'lu',
  'mt', 'cy', 'mk', 'al', 'ba', 'me', 'xk', 'mo', 'kh', 'la', 'mm', 'bn', 'bt', 'mv', 'fj', 'pg', 'sb', 'vu', 'to', 'nr',
  'pw', 'fm', 'ye', 'af', 'ao', 'bf', 'bj', 'bw', 'cd', 'cg', 'ci', 'cm', 'cv', 'ga', 'gm', 'gw', 'lr', 'mg', 'ml', 'mr',
  'mu', 'mw', 'mz', 'na', 'ne', 'rw', 'sc', 'sl', 'sn', 'st', 'sz', 'td', 'tz', 'ug', 'zm', 'zw',
];

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Apple's lookup answer for one country: each app someone rated there. */
export function parseLookup(json: unknown, country: string): Rating[] {
  const results = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: Rating[] = [];
  for (const r of results as Record<string, unknown>[]) {
    const id = num(r?.trackId);
    const average = num(r?.averageUserRating);
    const count = num(r?.userRatingCount);
    if (id === null || average === null || count === null || count <= 0) continue;
    out.push({ app: String(id), country, average, count });
  }
  return out;
}

export const RATINGS_SOURCE = 'appstore_ratings';

/** Ratings as metric days of the day they were read. */
export function ratingDays(ratings: Rating[], day: string) {
  return ratings.flatMap((r) => [
    { app: `${r.app}@${r.country}`, source: RATINGS_SOURCE, metric: 'rating_avg', day, value: r.average, unit: 'stars' },
    { app: `${r.app}@${r.country}`, source: RATINGS_SOURCE, metric: 'rating_count', day, value: r.count, unit: 'count' },
  ]);
}

/** The storefronts still to read today, at most `limit`, in the order of `STOREFRONTS`. */
export function countriesDue(readToday: Set<string>, limit: number): string[] {
  return STOREFRONTS.filter((c) => !readToday.has(c)).slice(0, limit);
}

/** Each app with its stars over all countries and per country; the most rated first, unrated last. */
export function summarizeRatings(ratings: Rating[], apps: AppRecord[]): AppRatings[] {
  const byApp = new Map<string, Rating[]>();
  for (const a of apps) byApp.set(a.id, []);
  for (const r of ratings) byApp.set(r.app, [...(byApp.get(r.app) ?? []), r]);
  const out: AppRatings[] = [...byApp].map(([app, rs]) => {
    const known = apps.find((a) => a.id === app);
    const count = rs.reduce((n, r) => n + r.count, 0);
    const average = count > 0 ? Math.round((rs.reduce((n, r) => n + r.average * r.count, 0) / count) * 100) / 100 : null;
    return {
      app,
      name: known?.name ?? `id ${app}`,
      projectId: known?.projectId ?? null,
      average,
      count,
      countries: rs.map(({ country, average, count }) => ({ country, average, count })).sort((a, b) => b.count - a.count || a.country.localeCompare(b.country)),
    };
  });
  return out.sort((a, b) => b.count - a.count);
}
