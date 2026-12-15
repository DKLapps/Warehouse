import { describe, expect, it } from 'vitest';
import { dailyQuery, fetchPostHog, parseDaily, parseRetention, posthogConfig, retentionQuery } from '@/lib/metrics/posthog';

describe('PostHog', () => {
  it('is configured by its key; the host defaults to the US cloud', () => {
    expect(posthogConfig({})).toBeNull();
    expect(posthogConfig({ POSTHOG_API_KEY: 'phx' })).toEqual({ key: 'phx', host: 'https://us.posthog.com' });
    expect(posthogConfig({ POSTHOG_API_KEY: 'phx', POSTHOG_HOST: 'https://eu.posthog.com/' })?.host).toBe('https://eu.posthog.com');
  });

  it('asks for whole UTC days, the last one included', () => {
    const q = dailyQuery('2026-12-01', '2026-12-13');
    expect(q).toContain("toDateTime('2026-12-01 00:00:00')");
    expect(q).toContain("toDateTime('2026-12-14 00:00:00')");
  });

  it('a row is a day of five counts; anything else is skipped', () => {
    const days = parseDaily({ results: [['2026-12-13', 14, 13, 4, 6, 1], ['nope', 1, 1, 1, 1, 1], 'x'] }, '806327');
    expect(days).toHaveLength(5);
    expect(days[0]).toEqual({ app: 'ph:806327', source: 'posthog', metric: 'app_active', day: '2026-12-13', value: 14, unit: 'count' });
    expect(days.map((d) => [d.metric, d.value])).toEqual([
      ['app_active', 14],
      ['app_new_users', 13],
      ['app_onboarded', 4],
      ['app_paywall', 6],
      ['app_errors', 1],
    ]);
  });

  it('retention: cohorts by the day of install, read 37 days back so day 30 comes in', () => {
    const q = retentionQuery('2026-11-06', '2026-12-13');
    expect(q).toContain("minIf(toDate(timestamp), event = 'Application Installed')");
    expect(q).toContain('addDays(d0, 30)');
    expect(q).toContain("toDateTime('2026-12-14 00:00:00')");
    const days = parseRetention({ results: [['2026-12-13', 13, 3, 0, 0]] }, '7');
    expect(days.map((d) => [d.app, d.metric, d.value])).toEqual([
      ['ph:7', 'app_cohort', 13],
      ['ph:7', 'app_d1', 3],
      ['ph:7', 'app_d7', 0],
      ['ph:7', 'app_d30', 0],
    ]);
  });

  it('reads every project the key sees, one query each, and names a failure by status only', async () => {
    const asked: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/projects/')) return Response.json({ results: [{ id: 806327, name: 'Tenra' }] });
      return Response.json({ results: [['2026-12-13', 1, 2, 3, 4, 5]] });
    }) as typeof fetch;
    const got = await fetchPostHog({ key: 'k', host: 'https://us.posthog.com' }, '2026-12-13', '2026-12-13', fetchFn);
    expect(got).toEqual([{ project: { id: '806327', name: 'Tenra' }, days: expect.any(Array) }]);
    expect(asked).toEqual([
      'GET https://us.posthog.com/api/projects/',
      'POST https://us.posthog.com/api/projects/806327/query/',
      'POST https://us.posthog.com/api/projects/806327/query/',
    ]);

    const failing = (async () => new Response('{"detail":"secret"}', { status: 403 })) as unknown as typeof fetch;
    await expect(fetchPostHog({ key: 'k', host: 'h' }, '2026-12-13', '2026-12-13', failing)).rejects.toThrow('PostHog /api/projects/: HTTP 403');
  });
});
