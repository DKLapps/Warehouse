import { describe, expect, it } from 'vitest';
import {
  appOwner,
  adResult,
  ownerFromDocs,
  digestLines,
  summarize,
  trialCostAlerts,
  type MetricDay,
  type MetricName,
  type MetricSource,
  type Money,
} from '@/lib/domain/metrics';
import { NOW } from '../helpers/factories';

// NOW is 2026-11-25: the 7-day period is 18–24 November, the one before it 11–17 November.
const TENRA_APP = '6761530361';
const DALADA_APP = '6817603558';

const SOURCE: Record<MetricName, MetricSource> = {
  installs: 'appstore_sales',
  redownloads: 'appstore_sales',
  ad_impressions: 'apple_ads',
  ad_taps: 'apple_ads',
  ad_installs: 'apple_ads',
  ad_spend: 'apple_ads',
  trials_new: 'revenuecat',
  paid_new: 'revenuecat',
  actives: 'revenuecat',
  mrr: 'revenuecat',
  revenue_net: 'revenuecat',
  revenue_gross: 'revenuecat',
  app_active: 'posthog',
  app_new_users: 'posthog',
  app_onboarded: 'posthog',
  app_paywall: 'posthog',
  app_errors: 'posthog',
  app_cohort: 'posthog',
  app_d1: 'posthog',
  app_d7: 'posthog',
  app_d30: 'posthog',
};
const MONEY = new Set<MetricName>(['ad_spend', 'mrr', 'revenue_net', 'revenue_gross']);

function d(app: string, metric: MetricName, day: string, value: number, unit?: string): MetricDay {
  return { app, source: SOURCE[metric], metric, day, value, unit: unit ?? (MONEY.has(metric) ? 'USD' : 'count') };
}

/** The same value on every day from `from` to `to` (inclusive, November). */
function each(app: string, metric: MetricName, from: number, to: number, value: number, unit?: string): MetricDay[] {
  const out: MetricDay[] = [];
  for (let n = from; n <= to; n++) out.push(d(app, metric, `2026-11-${String(n).padStart(2, '0')}`, value, unit));
  return out;
}

const owner = appOwner(
  [
    { id: 'p-tenra', name: 'Tenra', storeUrl: 'https://apps.apple.com/app/id6761530361' },
    { id: 'p-dalada', name: 'Dalada', storeUrl: 'https://apps.apple.com/kz/app/dalada/id6817603558' },
    { id: 'p-platina', name: 'Platina', storeUrl: null },
  ],
  { proj3c40e272: { name: 'Tenra', projectId: null } },
);
const RC = 'rc:proj3c40e272';

describe('appOwner', () => {
  it('finds the project by the App Store id in its passport link', () => {
    expect(owner(TENRA_APP)).toEqual({ projectId: 'p-tenra', name: 'Tenra' });
    expect(owner(DALADA_APP)).toEqual({ projectId: 'p-dalada', name: 'Dalada' });
  });

  it('a RevenueCat project belongs to the Warehouse project of the same name, or to the chosen one', () => {
    expect(owner(RC)).toEqual({ projectId: 'p-tenra', name: 'Tenra' });
    const chosen = appOwner([{ id: 'p-x', name: 'X', storeUrl: null }], { r1: { name: 'Other', projectId: 'p-x' } });
    expect(chosen('rc:r1')).toEqual({ projectId: 'p-x', name: 'X' });
  });

  it('a RevenueCat project named after the App Store title («Tenra: Budget, …») belongs to Tenra', () => {
    const titled = appOwner([{ id: 'p-tenra', name: 'Tenra', storeUrl: null }], { r1: { name: 'Tenra: Budget, Expense Tracker', projectId: null } });
    expect(titled('rc:r1')).toEqual({ projectId: 'p-tenra', name: 'Tenra' });
  });

  it('an app no passport links to is «Без проекта»', () => {
    expect(owner('999')).toEqual({ projectId: null, name: 'Без проекта' });
    expect(owner('rc:unknown')).toEqual({ projectId: null, name: 'Без проекта' });
  });
});

describe('summarize', () => {
  const rows = [
    ...each(TENRA_APP, 'installs', 11, 17, 10), // 70 before
    ...each(TENRA_APP, 'installs', 18, 24, 11), // 77 now
    ...each(TENRA_APP, 'redownloads', 18, 24, 1),
    ...each(TENRA_APP, 'ad_installs', 18, 24, 15),
    ...each(TENRA_APP, 'ad_spend', 18, 24, 9),
    d(RC, 'trials_new', '2026-11-20', 2),
    d(RC, 'trials_new', '2026-11-22', 1),
    d(RC, 'actives', '2026-11-23', 4),
    d(RC, 'actives', '2026-11-24', 5),
    d(RC, 'mrr', '2026-11-24', 12.5),
    d(RC, 'revenue_net', '2026-11-21', 13),
    d(RC, 'revenue_gross', '2026-11-21', 20),
    ...each(DALADA_APP, 'installs', 18, 23, 2),
    ...each('424242', 'installs', 18, 24, 1),
  ];
  const all = summarize(rows, owner, 7, NOW);
  const [tenra, dalada, orphan] = [all[0]!, all[1]!, all[2]!];

  it('sums the period that ends yesterday and compares it with the one before', () => {
    expect(tenra.name).toBe('Tenra');
    expect(tenra.installs).toMatchObject({ value: 77, previous: 70 });
    expect(tenra.installs.change).toBeCloseTo(0.1);
    expect(tenra.redownloads.value).toBe(7);
    expect(tenra.trials.value).toBe(3);
  });

  it('actives and MRR are the last day of the period, revenue is the net sum', () => {
    expect(tenra.actives.value).toBe(5);
    expect(tenra.mrr.value).toEqual({ amount: 12.5, currency: 'USD' });
    expect(tenra.revenue).toMatchObject({ value: { amount: 13, currency: 'USD' }, net: true });
  });

  it('without net revenue the gross one is shown, marked so', () => {
    const p = summarize([d(RC, 'revenue_gross', '2026-11-21', 20)], owner, 7, NOW)[0]!;
    expect(p.revenue).toMatchObject({ value: { amount: 20, currency: 'USD' }, net: false });
  });

  it('prices: spend over ad installs, spend over trials, trials over installs', () => {
    expect(tenra.costPerInstall).toEqual({ amount: 63 / 105, currency: 'USD' });
    expect(tenra.costPerTrial).toEqual({ amount: 21, currency: 'USD' });
    expect(tenra.installToTrial).toBeCloseTo(3 / 77);
  });

  it('a product without ads or RevenueCat has no prices, and lists only its sources', () => {
    expect(dalada.sources).toEqual(['appstore_sales']);
    expect(dalada.costPerInstall).toBeNull();
    expect(dalada.costPerTrial).toBeNull();
    expect(dalada.trials.value).toBeNull();
  });

  it('change: new when there was nothing before, null when nothing either time', () => {
    expect(dalada.installs.change).toBe('new');
    expect(tenra.paid).toEqual({ value: 0, previous: 0, change: null });
  });

  it('products are ordered by installs; an unlinked app is kept as «Без проекта»', () => {
    expect(summarize(rows, owner, 7, NOW).map((p) => p.name)).toEqual(['Tenra', 'Dalada', 'Без проекта']);
    expect(orphan).toMatchObject({ projectId: null, installs: { value: 7 } });
  });

  it('says up to which day each source has data', () => {
    expect(dalada.dataUntil).toEqual({ appstore_sales: '2026-11-23' });
    expect(tenra.dataUntil).toMatchObject({ appstore_sales: '2026-11-24', revenuecat: '2026-11-24' });
  });

  it('a source a day or two late compares equal periods that end at its last day, not a short week', () => {
    const late = [...each(TENRA_APP, 'installs', 1, 23, 10)];
    const p = summarize(late, owner, 7, NOW)[0]!;
    expect(p.installs).toEqual({ value: 70, previous: 70, change: 0 });
    expect(p.dataUntil.appstore_sales).toBe('2026-11-23');
  });

  it('a source silent for longer is not stretched: those days count as nothing', () => {
    const silent = [...each(TENRA_APP, 'installs', 1, 20, 10)];
    expect(summarize(silent, owner, 7, NOW)[0]!.installs.value).toBe(30);
  });

  it('the daily series covers every day of the period', () => {
    expect(tenra.daily).toHaveLength(7);
    expect(tenra.daily[2]).toMatchObject({ day: '2026-11-20', installs: 11, trials: 2, adSpend: 9 });
  });

  it('MRR and actives add up the last day of each app, not the last row of one of them', () => {
    const two = appOwner([{ id: 'p-tenra', name: 'Tenra', storeUrl: null }], {
      a: { name: 'Tenra', projectId: null },
      b: { name: 'Tenra Pro', projectId: 'p-tenra' },
    });
    const p = summarize(
      [d('rc:a', 'mrr', '2026-11-23', 10), d('rc:a', 'mrr', '2026-11-24', 12), d('rc:b', 'mrr', '2026-11-22', 5), d('rc:a', 'actives', '2026-11-24', 3), d('rc:b', 'actives', '2026-11-24', 2)],
      two,
      7,
      NOW,
    )[0]!;
    expect(p.mrr.value).toEqual({ amount: 17, currency: 'USD' });
    expect(p.actives.value).toBe(5);
  });

  it('apps without a project are separate products: one app\'s spend is not divided by another\'s trials', () => {
    const o = appOwner([], { r1: { name: 'Other', projectId: null } }, [{ id: '424242', name: 'Paws World', projectId: null }]);
    const ps = summarize([...each('424242', 'ad_spend', 18, 24, 1), d('rc:r1', 'trials_new', '2026-11-20', 7)], o, 7, NOW);
    expect(ps.map((p) => p.name).sort()).toEqual(['Other', 'Paws World']);
    expect(ps.every((p) => p.projectId === null && p.costPerTrial === null)).toBe(true);
  });

  it('a source\'s last read day, when known, is its «data until» and sets its lag, even on days with no sales', () => {
    const p = summarize(each(DALADA_APP, 'installs', 10, 20, 2), owner, 7, NOW, { appstore_sales: '2026-11-23' })[0]!;
    expect(p.dataUntil).toEqual({ appstore_sales: '2026-11-23' });
    // Lag 1: the period is 17–23 November.
    expect(p.installs.value).toBe(8);
  });

  it('the funnel: impressions, taps and their rates, trial to paid, the price of a paying user', () => {
    const p = summarize(
      [
        ...each(TENRA_APP, 'ad_impressions', 18, 24, 100),
        ...each(TENRA_APP, 'ad_taps', 18, 24, 10),
        ...each(TENRA_APP, 'ad_installs', 18, 24, 4),
        ...each(TENRA_APP, 'ad_spend', 18, 24, 2),
        ...each(TENRA_APP, 'installs', 18, 24, 5),
        d(RC, 'trials_new', '2026-11-20', 4),
        d(RC, 'paid_new', '2026-11-22', 2),
      ],
      owner,
      7,
      NOW,
    )[0]!;
    expect(p.adImpressions.value).toBe(700);
    expect(p.adTaps.value).toBe(70);
    expect(p.tapRate).toBeCloseTo(0.1);
    expect(p.tapToInstall).toBeCloseTo(28 / 70);
    expect(p.trialToPaid).toBeCloseTo(0.5);
    expect(p.costPerPaid).toEqual({ amount: 7, currency: 'USD' });
  });

  it('ROAS is revenue over ad spend in the same currency, compared with the period before', () => {
    const p = summarize(
      [
        ...each(TENRA_APP, 'ad_spend', 11, 24, 1),
        d(RC, 'revenue_net', '2026-11-15', 3.5),
        d(RC, 'revenue_net', '2026-11-20', 14),
      ],
      owner,
      7,
      NOW,
    )[0]!;
    expect(p.roas.value).toBeCloseTo(2);
    expect(p.roas.previous).toBeCloseTo(0.5);
    const kzt = summarize([...each(TENRA_APP, 'ad_spend', 18, 24, 100, 'KZT'), d(RC, 'revenue_net', '2026-11-20', 14)], owner, 7, NOW)[0]!;
    expect(kzt.roas.value).toBeNull();
  });

  it('the daily series has ad installs, paid and revenue too', () => {
    expect(tenra.daily[3]).toMatchObject({ day: '2026-11-21', adInstalls: 15, paid: 0, revenue: 13 });
  });

  it('30 days is a period too', () => {
    expect(summarize(rows, owner, 30, NOW)[0]!.daily).toHaveLength(30);
  });

  it('PostHog: daily active users on average, new users, onboarding and paywall shares, errors', () => {
    const ph = appOwner([{ id: 'p-tenra', name: 'Tenra', storeUrl: null }], { 'ph:806327': { name: 'Tenra', projectId: null } });
    const p = summarize(
      [
        ...each('ph:806327', 'app_active', 18, 24, 10),
        ...each('ph:806327', 'app_active', 11, 17, 5),
        ...each('ph:806327', 'app_new_users', 18, 24, 4),
        ...each('ph:806327', 'app_onboarded', 18, 24, 2),
        ...each('ph:806327', 'app_paywall', 18, 24, 1),
        d('ph:806327', 'app_errors', '2026-11-20', 3),
      ],
      ph,
      7,
      NOW,
    )[0]!;
    expect(p.name).toBe('Tenra');
    expect(p.sources).toEqual(['posthog']);
    expect(p.appActive).toMatchObject({ value: 10, previous: 5, change: 1 });
    expect(p.appNewUsers.value).toBe(28);
    expect(p.onboardRate).toBeCloseTo(0.5);
    expect(p.paywallRate).toBeCloseTo(0.25);
    expect(p.appErrors.value).toBe(3);
    expect(p.daily[0]).toMatchObject({ appActive: 10 });
  });

  it('PostHog retention: each day N over the cohorts old enough, against the period before', () => {
    const ph = appOwner([{ id: 'p-tenra', name: 'Tenra', storeUrl: null }], { 'ph:1': { name: 'Tenra', projectId: null } });
    const p = summarize(
      [
        d('ph:1', 'app_active', '2026-11-24', 5),
        // Day 1 counts the cohorts of 17–23 November, the period before 10–16.
        ...each('ph:1', 'app_cohort', 17, 23, 10),
        ...each('ph:1', 'app_d1', 17, 23, 4),
        ...each('ph:1', 'app_cohort', 10, 16, 10),
        ...each('ph:1', 'app_d1', 10, 16, 2),
        // A cohort too young for day 1 is not counted, whatever it says.
        d('ph:1', 'app_cohort', '2026-11-24', 100),
        // Day 30: the cohorts of 19–25 October.
        d('ph:1', 'app_cohort', '2026-10-20', 20),
        d('ph:1', 'app_d30', '2026-10-20', 3),
      ],
      ph,
      7,
      NOW,
    )[0]!;
    expect(p.retention.d1.value).toBeCloseTo(0.4);
    expect(p.retention.d1.previous).toBeCloseTo(0.2);
    expect(p.retention.d1.change).toBeCloseTo(1);
    expect(p.retention.d30.value).toBeCloseTo(0.15);
    expect(p.retention.d7.value).toBeCloseTo(0);
    expect(summarize([d(TENRA_APP, 'installs', '2026-11-20', 1)], owner, 7, NOW)[0]!.retention.d1.value).toBeNull();
  });

  it('prices are not mixed across currencies: spend in KZT over trials stays KZT', () => {
    const p = summarize([...each(TENRA_APP, 'ad_spend', 18, 24, 1000, 'KZT'), d(RC, 'trials_new', '2026-11-20', 2)], owner, 7, NOW)[0]!;
    expect(p.costPerTrial).toEqual({ amount: 3500, currency: 'KZT' });
  });
});

describe('trialCostAlerts', () => {
  const week = (trials: number, spend: number) =>
    summarize([d(RC, 'trials_new', '2026-11-20', trials), d(TENRA_APP, 'ad_spend', '2026-11-20', spend)], owner, 7, NOW);

  it('a trial dearer than the limit, with at least three trials, is a signal', () => {
    expect(trialCostAlerts(week(3, 62), 15)).toEqual([
      { projectId: 'p-tenra', name: 'Tenra', cost: { amount: 62 / 3, currency: 'USD' } },
    ]);
  });

  it('too few trials or a cheap trial is not', () => {
    expect(trialCostAlerts(week(2, 62), 15)).toEqual([]);
    expect(trialCostAlerts(week(3, 40), 15)).toEqual([]);
  });
});

describe('digestLines', () => {
  it('one line per product for yesterday', () => {
    const rows = [d(TENRA_APP, 'installs', '2026-11-24', 21), d(RC, 'trials_new', '2026-11-24', 1), d(TENRA_APP, 'ad_spend', '2026-11-24', 9)];
    expect(digestLines(rows, owner, NOW)).toEqual(['Tenra: 21 установка, 1 пробный, реклама $9']);
  });

  it('when App Store has not published yesterday yet, the line is about the day before and names it', () => {
    const rows = [d(DALADA_APP, 'installs', '2026-11-23', 18)];
    expect(digestLines(rows, owner, NOW)).toEqual(['Dalada, 23 нояб.: 18 установок']);
  });

  it('a product with no numbers has no line', () => {
    expect(digestLines([], owner, NOW)).toEqual([]);
  });
});

describe('ownerFromDocs', () => {
  it('reads the store link from each repository passport and the project the repository belongs to', () => {
    const o = ownerFromDocs(
      [{ id: 'p-tenra', name: 'Tenra' }],
      [{ fullName: 'dkicekeeper/Tenra', projectId: 'p-tenra' }],
      [{ repo: 'dkicekeeper/Tenra', kind: 'project', fields: { links: { store: 'https://apps.apple.com/app/id6761530361' } } }],
      {},
    );
    expect(o(TENRA_APP)).toEqual({ projectId: 'p-tenra', name: 'Tenra' });
    expect(o(DALADA_APP)).toEqual({ projectId: null, name: 'Без проекта' });
  });

  it('an app the App Store team lists with a project belongs to it even without a passport link', () => {
    const o = ownerFromDocs([{ id: 'p-dalada', name: 'Dalada' }], [], [], {}, [{ id: DALADA_APP, name: 'Dalada: Fishing', projectId: 'p-dalada' }]);
    expect(o(DALADA_APP)).toEqual({ projectId: 'p-dalada', name: 'Dalada' });
  });
});

describe('adResult', () => {
  const p = (revenue: Money | null, adSpend: Money | null) => ({ revenue: { value: revenue }, adSpend: { value: adSpend } });
  it('is the revenue less what the ads cost, in one currency', () => {
    expect(adResult(p({ amount: 1.93, currency: 'USD' }, { amount: 70.68, currency: 'USD' }))).toEqual({ amount: -68.75, currency: 'USD' });
  });
  it('counts no revenue as nothing earned', () => {
    expect(adResult(p(null, { amount: 12, currency: 'USD' }))).toEqual({ amount: -12, currency: 'USD' });
  });
  it('has nothing to say without ads, or across two currencies', () => {
    expect(adResult(p({ amount: 5, currency: 'USD' }, null))).toBeNull();
    expect(adResult(p({ amount: 5, currency: 'EUR' }, { amount: 3, currency: 'USD' }))).toBeNull();
  });
});
