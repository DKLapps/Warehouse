import { countriesDue, parseLookup, type Rating } from '@/lib/domain/ratings';
import type { Store } from '@/lib/store/store';
import { SourceError } from './jwt';

/**
 * App ratings per country from Apple's public lookup (`itunes.apple.com/lookup`): no key, but about
 * twenty requests a minute, one country each. So a tick reads a few countries, all the team's apps
 * in one request per country, and the storefronts take about half a day of hourly ticks.
 */

export type LookupRatings = (apps: string[], country: string) => Promise<Rating[]>;

export const RATINGS_PER_TICK = 15;

export function lookupClient(fetchFn: typeof fetch = fetch): LookupRatings {
  return async (apps, country) => {
    const q = new URLSearchParams({ id: apps.join(','), country, entity: 'software' });
    const res = await fetchFn(`https://itunes.apple.com/lookup?${q}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new SourceError(res.status, 'App Store lookup');
    return parseLookup(await res.json(), country);
  };
}

/**
 * Runs from the tick. The apps are the team's (as releases read them), else those the passports
 * link. A country that fails is asked again on a later tick the same day. The answer is a status only.
 */
export async function collectRatings(store: Store, now: Date, lookup: LookupRatings): Promise<string> {
  const apps = (await store.listApps()).map((a) => a.id).sort();
  if (apps.length === 0) return 'no apps';
  const day = now.toISOString().slice(0, 10);
  const due = countriesDue(await store.ratingCountriesReadOn(day), RATINGS_PER_TICK);
  if (due.length === 0) return 'fresh';

  const read: string[] = [];
  const failed: string[] = [];
  const ratings: Rating[] = [];
  for (const country of due) {
    try {
      ratings.push(...(await lookup(apps, country)));
      read.push(country);
    } catch {
      failed.push(country);
    }
  }
  if (read.length > 0) await store.saveRatings(ratings, read, day, now);
  if (read.length === 0) {
    await store.touchSource('appstore_ratings', now, false, `не прочитано: ${failed.join(', ')}`.slice(0, 300));
    return 'failed';
  }
  await store.touchSource('appstore_ratings', now, true, failed.length > 0 ? `не прочитано: ${failed.join(', ')}`.slice(0, 300) : null);
  return failed.length > 0 ? 'partial' : 'ok';
}
