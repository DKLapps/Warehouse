import { describe, expect, it } from 'vitest';
import { errorAlerts, weekAlerts } from '@/lib/domain/alerts';
import { appOwner, summarize, type MetricDay, type MetricName, type MetricSource } from '@/lib/domain/metrics';
import { NOW } from '../helpers/factories';

// NOW is 2026-11-25: yesterday is the 24th, the week 18–24 November, the one before 11–17.
const TENRA = '6761530361';
const PH = 'ph:42';
const owner = appOwner([{ id: 'p-tenra', name: 'Tenra', storeUrl: 'https://apps.apple.com/app/id6761530361' }], {
  'ph:42': { name: 'Tenra', projectId: 'p-tenra' },
});

const SOURCE: Partial<Record<MetricName, MetricSource>> = {
  installs: 'appstore_sales',
  ad_spend: 'apple_ads',
  revenue_net: 'revenuecat',
  app_errors: 'posthog',
};
function each(app: string, metric: MetricName, from: number, to: number, value: number): MetricDay[] {
  const out: MetricDay[] = [];
  for (let n = from; n <= to; n++) {
    out.push({ app, source: SOURCE[metric]!, metric, day: `2026-11-${String(n).padStart(2, '0')}`, value, unit: metric === 'ad_spend' || metric === 'revenue_net' ? 'USD' : 'count' });
  }
  return out;
}

describe('errorAlerts', () => {
  it('raises a request when yesterday had many more errors than the week before', () => {
    const rows = [...each(PH, 'app_errors', 17, 23, 5), ...each(PH, 'app_errors', 24, 24, 40)];
    const [a, ...rest] = errorAlerts(rows, owner, NOW);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ kind: 'metrics_errors', level: 'request', projectId: 'p-tenra', key: 'metrics:errors:p-tenra:2026-11-24' });
    expect(a?.text).toBe('Всплеск ошибок вчера: 40, в 8 раз больше обычного');
  });

  it('stays quiet on a usual day, on few errors, and without yesterday', () => {
    expect(errorAlerts([...each(PH, 'app_errors', 17, 24, 30)], owner, NOW)).toEqual([]);
    expect(errorAlerts([...each(PH, 'app_errors', 24, 24, 10)], owner, NOW)).toEqual([]);
    expect(errorAlerts([...each(PH, 'app_errors', 17, 23, 0)], owner, NOW)).toEqual([]);
  });

  it('names an app that had almost no errors before', () => {
    expect(errorAlerts(each(PH, 'app_errors', 24, 24, 25), owner, NOW)[0]?.text).toBe('Всплеск ошибок вчера: 25, обычно их почти нет');
  });
});

describe('weekAlerts', () => {
  const week = (rows: MetricDay[]) => weekAlerts(summarize(rows, owner, 7, NOW), NOW);

  it('raises falls of installs and revenue in steps, and holds the text while the fall does not deepen', () => {
    const rows = [...each(TENRA, 'installs', 11, 17, 10), ...each(TENRA, 'installs', 18, 24, 5), ...each(TENRA, 'revenue_net', 11, 17, 10), ...each(TENRA, 'revenue_net', 18, 24, 1)];
    const out = week(rows);
    expect(out.map((a) => [a.key, a.kind, a.text])).toEqual([
      ['metrics:installs-drop:p-tenra', 'metrics_drop', 'Установки за неделю упали на 40 %+ к прошлой'],
      ['metrics:revenue-drop:p-tenra', 'metrics_drop', 'Выручка за неделю упала на 80 %+ к прошлой'],
    ]);
    const deeper = [...each(TENRA, 'installs', 11, 17, 10), ...each(TENRA, 'installs', 18, 24, 4)];
    expect(week(deeper)[0]?.text).toBe('Установки за неделю упали на 60 %+ к прошлой');
  });

  it('ignores a fall from a small base and a small fall', () => {
    expect(week([...each(TENRA, 'installs', 11, 17, 2), ...each(TENRA, 'installs', 18, 24, 0)])).toEqual([]);
    expect(week([...each(TENRA, 'installs', 11, 17, 10), ...each(TENRA, 'installs', 18, 24, 7)])).toEqual([]);
  });

  it('raises ads in the red: spend above all revenue, from a meaningful spend', () => {
    const red = [...each(TENRA, 'ad_spend', 18, 24, 3), ...each(TENRA, 'revenue_net', 18, 24, 1)];
    expect(week(red)).toMatchObject([{ key: 'metrics:ads-loss:p-tenra', kind: 'metrics_ads_loss', level: 'request' }]);
    expect(week([...each(TENRA, 'ad_spend', 18, 24, 1)])).toEqual([]);
    expect(week([...each(TENRA, 'ad_spend', 18, 24, 3), ...each(TENRA, 'revenue_net', 18, 24, 4)])).toEqual([]);
  });
});
