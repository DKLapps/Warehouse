import { describe, expect, it } from 'vitest';
import { STOREFRONTS, countriesDue, parseLookup, ratingDays, summarizeRatings, type Rating } from '@/lib/domain/ratings';

describe('parseLookup', () => {
  it('takes each app’s average and count in that country, and skips apps nobody rated there', () => {
    const json = {
      resultCount: 3,
      results: [
        { trackId: 111, averageUserRating: 4.6123, userRatingCount: 57 },
        { trackId: 222, averageUserRating: 0, userRatingCount: 0 },
        { trackId: 'junk' },
      ],
    };
    expect(parseLookup(json, 'kz')).toEqual([{ app: '111', country: 'kz', average: 4.6123, count: 57 }]);
    expect(parseLookup(null, 'kz')).toEqual([]);
    expect(parseLookup({ results: 'x' }, 'kz')).toEqual([]);
  });
});

describe('ratingDays and back', () => {
  it('keeps a rating as two metric days of the app in that country', () => {
    const rows = ratingDays([{ app: '111', country: 'kz', average: 4.5, count: 10 }], '2026-12-11');
    expect(rows).toEqual([
      { app: '111@kz', source: 'appstore_ratings', metric: 'rating_avg', day: '2026-12-11', value: 4.5, unit: 'stars' },
      { app: '111@kz', source: 'appstore_ratings', metric: 'rating_count', day: '2026-12-11', value: 10, unit: 'count' },
    ]);
  });
});

describe('countriesDue', () => {
  it('gives the storefronts not read today, the biggest first, a few at a time', () => {
    const due = countriesDue(new Set(['us']), 3);
    expect(due).toHaveLength(3);
    expect(due).not.toContain('us');
    expect(due[0]).toBe(STOREFRONTS.filter((c) => c !== 'us')[0]);
    expect(countriesDue(new Set(STOREFRONTS), 3)).toEqual([]);
  });

  it('knows every storefront once, in lowercase', () => {
    expect(new Set(STOREFRONTS).size).toBe(STOREFRONTS.length);
    expect(STOREFRONTS.every((c) => /^[a-z]{2}$/.test(c))).toBe(true);
    expect(STOREFRONTS.length).toBeGreaterThan(150);
    expect(STOREFRONTS).toContain('kz');
  });
});

describe('summarizeRatings', () => {
  const apps = [
    { id: '111', name: 'Tenra', bundleId: null, projectId: 'p-tenra' },
    { id: '222', name: 'Platina', bundleId: null, projectId: 'p-platina' },
  ];
  it('weighs the countries by their counts and lists them and the apps, the most rated first', () => {
    const ratings: Rating[] = [
      { app: '111', country: 'us', average: 4, count: 10 },
      { app: '111', country: 'kz', average: 5, count: 30 },
      { app: '333', country: 'us', average: 3, count: 1 },
    ];
    expect(summarizeRatings(ratings, apps)).toEqual([
      {
        app: '111',
        name: 'Tenra',
        projectId: 'p-tenra',
        average: 4.75,
        count: 40,
        countries: [
          { country: 'kz', average: 5, count: 30 },
          { country: 'us', average: 4, count: 10 },
        ],
      },
      { app: '333', name: 'id 333', projectId: null, average: 3, count: 1, countries: [{ country: 'us', average: 3, count: 1 }] },
      { app: '222', name: 'Platina', projectId: 'p-platina', average: null, count: 0, countries: [] },
    ]);
  });
});
