'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { PERIODS, formatMoney, type KPI, type MetricSource, type Money, type Period, type ProductMetrics } from '@/lib/domain/metrics';
import { cn } from '@/lib/utils';
import { plural } from './format';
import { EmptyRow, Notice, Page, Pill, link } from './page';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from './ui/chart';
import { Skeleton } from './ui/skeleton';

interface SourceState {
  source: MetricSource;
  configured: boolean;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  note: string | null;
  dataUntil: string | null;
}

interface MetricsResponse {
  days: Period;
  trialCostLimit: number;
  products: ProductMetrics[];
  total: { installs: KPI<number>; revenue: Money[]; revenueNet: boolean; adSpend: Money[] };
  sources: SourceState[];
}

const SOURCE_NAME: Record<MetricSource, string> = {
  revenuecat: 'RevenueCat',
  appstore_sales: 'Продажи App Store',
  apple_ads: 'Apple Ads',
  posthog: 'PostHog',
};
const SETUP_URL = 'https://github.com/DKLapps/Warehouse/blob/main/docs/setup.md#метрики';

const int = (n: number) => new Intl.NumberFormat('ru-RU').format(Math.round(n));
const percent = (share: number) => {
  const p = share * 100;
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: Math.abs(p) < 10 ? 1 : 0 }).format(p)}%`;
};
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const when = (iso: string) =>
  new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function useMetrics(days: number) {
  const router = useRouter();
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [failedFor, setFailedFor] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/metrics?days=${days}`, { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) return router.replace('/login');
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as MetricsResponse;
        if (alive) setData(body);
      })
      .catch(() => alive && setFailedFor(days));
    return () => {
      alive = false;
    };
  }, [days, router]);
  return { data: data?.days === days ? data : null, stale: data, failed: failedFor === days };
}

function Change({ kpi }: { kpi: KPI }) {
  if (kpi.change === null || kpi.value === null) return null;
  if (kpi.change === 'new') return <span className="text-xs text-muted-foreground">новое</span>;
  const up = kpi.change > 0;
  return (
    <span className={cn('text-xs tabular-nums', kpi.change === 0 ? 'text-muted-foreground' : up ? 'text-success' : 'text-destructive')}>
      {up ? '↑' : kpi.change < 0 ? '↓' : ''}
      {percent(Math.abs(kpi.change))}
    </span>
  );
}

const show = (v: number | Money | null) => (v === null ? '—' : typeof v === 'number' ? int(v) : formatMoney(v));

function Tile({ label, kpi, hint }: { label: string; kpi: KPI; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2" data-testid="metric-tile">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="flex items-baseline gap-2">
        <span className="text-lg font-semibold tabular-nums">{show(kpi.value)}</span>
        <Change kpi={kpi} />
      </span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

type Series = 'installs' | 'adInstalls' | 'trials' | 'paid' | 'adSpend' | 'revenue' | 'appActive';
const SERIES: Record<Series, { label: string; source: MetricSource; money?: boolean }> = {
  installs: { label: 'Установки', source: 'appstore_sales' },
  adInstalls: { label: 'Из рекламы', source: 'apple_ads' },
  trials: { label: 'Пробные', source: 'revenuecat' },
  paid: { label: 'Платные', source: 'revenuecat' },
  adSpend: { label: 'Реклама', source: 'apple_ads', money: true },
  revenue: { label: 'Выручка', source: 'revenuecat', money: true },
  appActive: { label: 'Активные', source: 'posthog' },
};

function DailyChart({ p }: { p: ProductMetrics }) {
  const available = (Object.keys(SERIES) as Series[]).filter((k) => p.sources.includes(SERIES[k].source));
  const [picked, setPicked] = useState<Series>(available[0] ?? 'installs');
  const series = available.includes(picked) ? picked : (available[0] ?? 'installs');
  if (available.length === 0) return null;
  const currency = (series === 'revenue' ? p.revenue.value?.currency : p.adSpend.value?.currency) ?? 'USD';
  const config: ChartConfig = { [series]: { label: SERIES[series].label, color: 'var(--chart-1)' } };
  const data = p.daily.map((d) => ({ ...d, label: day(d.day) }));
  const cell = (d: ProductMetrics['daily'][number], k: Series) =>
    SERIES[k].money ? formatMoney({ amount: d[k], currency: k === 'revenue' ? (p.revenue.value?.currency ?? 'USD') : (p.adSpend.value?.currency ?? 'USD') }) : int(d[k]);
  return (
    <div data-testid="metrics-chart" className="flex flex-col gap-2">
      <span className="flex flex-wrap gap-1.5" role="group" aria-label="Что на графике">
        {available.map((k) => (
          <Pill key={k} small active={series === k} onClick={() => setPicked(k)}>
            {SERIES[k].label}
          </Pill>
        ))}
      </span>
      <ChartContainer config={config} className="aspect-auto h-40 w-full">
        <BarChart data={data} accessibilityLayer margin={{ left: 0, right: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
          <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={!!SERIES[series].money} />
          <ChartTooltip
            cursor={{ fill: 'var(--muted)', opacity: 0.5 }}
            content={<ChartTooltipContent formatter={(v) => (SERIES[series].money ? formatMoney({ amount: Number(v), currency }) : int(Number(v)))} />}
          />
          <Bar dataKey={series} fill={`var(--color-${series})`} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Таблицей</summary>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full tabular-nums">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 text-left font-normal">День</th>
                {available.map((k) => (
                  <th key={k} className="py-1 pl-2 text-right font-normal">
                    {SERIES[k].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.daily.map((d) => (
                <tr key={d.day} className="border-t">
                  <td className="py-1">{day(d.day)}</td>
                  {available.map((k) => (
                    <td key={k} className="py-1 pl-2 text-right">
                      {cell(d, k)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** One step of the funnel: its count, and the share that went on from the step before. */
function Step({ label, value, rate }: { label: string; value: number | null; rate?: number | null }) {
  return (
    <li className="flex items-baseline gap-1.5">
      {rate !== undefined && <span className="text-xs text-muted-foreground tabular-nums">→ {rate === null ? '—' : percent(rate)} →</span>}
      <span className="flex flex-col">
        <span className="font-semibold tabular-nums">{value === null ? '—' : int(value)}</span>
        <span className="text-xs text-muted-foreground">{label}</span>
      </span>
    </li>
  );
}

function Funnel({ p }: { p: ProductMetrics }) {
  const has = (s: MetricSource) => p.sources.includes(s);
  const ads = has('apple_ads');
  const app = has('appstore_sales') || has('revenuecat');
  if (!ads && !app && !has('posthog')) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="metrics-funnel">
      {ads && (
        <ol className="flex flex-wrap items-end gap-x-2 gap-y-1" aria-label="Реклама">
          <Step label="показы" value={p.adImpressions.value} />
          <Step label="тапы" value={p.adTaps.value} rate={p.tapRate} />
          <Step label="установки из рекламы" value={p.adInstalls.value} rate={p.tapToInstall} />
        </ol>
      )}
      {app && (
        <ol className="flex flex-wrap items-end gap-x-2 gap-y-1" aria-label="Приложение">
          {has('appstore_sales') && (
            <Step label={p.redownloads.value ? `установки, и ${int(p.redownloads.value)} повторных` : 'установки'} value={p.installs.value} />
          )}
          {has('revenuecat') && (
            <>
              <Step label="пробные" value={p.trials.value} rate={has('appstore_sales') ? p.installToTrial : undefined} />
              <Step label="платные" value={p.paid.value} rate={p.trialToPaid} />
            </>
          )}
        </ol>
      )}
      {has('posthog') && (
        <ol className="flex flex-wrap items-end gap-x-2 gap-y-1" aria-label="В приложении">
          <Step label="новые в PostHog" value={p.appNewUsers.value} />
          <Step label="прошли онбординг" value={p.appOnboarded.value} rate={p.onboardRate} />
          <Step label="видели paywall" value={p.appPaywall.value} rate={p.paywallRate} />
        </ol>
      )}
      {ads && has('appstore_sales') && (
        <p className="text-xs text-muted-foreground">
          Apple Ads считает установку в день тапа и вместе с повторными, App Store — в день загрузки: числа могут не сойтись.
        </p>
      )}
    </div>
  );
}

const times = (n: number) => `×${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: n < 10 ? 2 : 1 }).format(n)}`;

function ProductCard({ p, limit }: { p: ProductMetrics; limit: number | null }) {
  const has = (s: MetricSource) => p.sources.includes(s);
  const missing = (['appstore_sales', 'revenuecat', 'apple_ads', 'posthog'] as MetricSource[]).filter((s) => !has(s));
  const prices: { label: string; value: string; warn?: boolean }[] = [];
  if (p.costPerInstall) prices.push({ label: 'Установка из рекламы (CPI)', value: formatMoney(p.costPerInstall) });
  if (p.costPerTrial) {
    const dear = limit !== null && p.costPerTrial.amount > limit;
    prices.push({
      label: limit !== null ? `Пробный (порог ${formatMoney({ amount: limit, currency: p.costPerTrial.currency })})` : 'Пробный',
      value: formatMoney(p.costPerTrial),
      warn: dear,
    });
  }
  if (p.costPerPaid) prices.push({ label: 'Платный', value: formatMoney(p.costPerPaid) });
  // A source behind the period's last day: its numbers cover the same number of days, ending earlier.
  const end = p.daily.at(-1)?.day;
  const behind = (Object.entries(p.dataUntil) as [MetricSource, string][])
    .filter(([, until]) => end && until < end)
    .map(([s, until]) => `${SOURCE_NAME[s]}: данные до ${day(until)}`);
  const roas = p.roas.value;

  return (
    <Card size="sm" data-testid="metrics-product">
      <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
        <CardTitle>
          <h2 className="text-base font-medium">{p.name}</h2>
        </CardTitle>
        <span className="flex flex-col items-end text-xs text-muted-foreground">
          {behind.length > 0 && <span data-testid="metrics-behind">{behind.join(' · ')}</span>}
          {missing.length > 0 && <span>не подключены: {missing.map((s) => SOURCE_NAME[s]).join(', ')}</span>}
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {(has('revenuecat') || has('apple_ads')) && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {has('revenuecat') && (
              <>
                <Tile label={p.revenue.net ? 'Выручка' : 'Выручка до комиссии'} kpi={p.revenue} hint={p.revenue.net ? 'чистыми' : undefined} />
                <Tile label="MRR" kpi={p.mrr} hint={p.actives.value !== null ? `подписок: ${int(p.actives.value)}` : undefined} />
              </>
            )}
            {has('apple_ads') && <Tile label="Реклама" kpi={p.adSpend} />}
            {has('revenuecat') && has('apple_ads') && (
              <div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2" data-testid="metric-tile">
                <span className="text-xs text-muted-foreground">ROAS</span>
                <span className="flex items-baseline gap-2">
                  <span className={cn('text-lg font-semibold tabular-nums', roas !== null && (roas >= 1 ? 'text-success' : 'text-warning'))}>
                    {roas === null ? '—' : times(roas)}
                  </span>
                  <Change kpi={p.roas} />
                </span>
                <span className="text-xs text-muted-foreground">выручка на $1 рекламы</span>
              </div>
            )}
          </div>
        )}
        {has('posthog') && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="metrics-app">
            <Tile label="Активных в день" kpi={p.appActive} hint="в среднем, PostHog" />
            <Tile label="Ошибки в приложении" kpi={p.appErrors} />
          </div>
        )}
        <Funnel p={p} />
        {prices.length > 0 && (
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="metrics-prices">
            {prices.map((x) => (
              <div key={x.label} className="flex items-baseline gap-1.5">
                <dt className="text-muted-foreground">{x.label}</dt>
                <dd className={cn('font-medium tabular-nums', x.warn && 'text-warning')}>{x.value}</dd>
              </div>
            ))}
          </dl>
        )}
        <DailyChart p={p} />
      </CardContent>
    </Card>
  );
}

function Sources({ sources }: { sources: SourceState[] }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid="metrics-sources">
      {sources.map((s, i) => (
        <span key={s.source}>
          {i > 0 && ' · '}
          {SOURCE_NAME[s.source]}:{' '}
          {!s.configured ? (
            'не настроен'
          ) : s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt) ? (
            <span className="text-destructive">
              ошибка {when(s.lastErrorAt)}
              {s.note ? `: ${s.note}` : ''}
            </span>
          ) : s.lastOkAt ? (
            `собрано ${when(s.lastOkAt)}${s.dataUntil ? `, данные до ${day(s.dataUntil)}` : ''}`
          ) : (
            'ещё не собирался'
          )}
        </span>
      ))}
    </p>
  );
}

export function Business() {
  const [days, setDays] = useState<Period>(7);
  const { data, stale, failed } = useMetrics(days);
  const shown = data ?? stale;
  const configured = shown?.sources.some((s) => s.configured) ?? true;
  const total = shown?.total;

  return (
    <Page
      title="Бизнес"
      wide
      aside={
        <span className="flex gap-1.5" role="group" aria-label="Период">
          {PERIODS.map((n) => (
            <Pill key={n} small active={days === n} onClick={() => setDays(n)}>
              {n} дней
            </Pill>
          ))}
        </span>
      }
    >
      {failed && <Notice tone="error">Не удалось загрузить цифры. Обновите страницу.</Notice>}
      {!shown && !failed && <Skeleton className="h-64 w-full rounded-xl" />}
      {shown && !configured && (
        <Notice tone="info">
          Источники цифр не подключены. Положите ключи RevenueCat, App Store Connect и Apple Ads в Vercel:{' '}
          <a href={SETUP_URL} target="_blank" rel="noreferrer" className={link}>
            как это сделать
          </a>
          .
        </Notice>
      )}
      {shown && total && shown.products.length > 0 && (
        <p className="text-sm" data-testid="metrics-total">
          Все продукты за {plural(shown.days, ['день', 'дня', 'дней'])}:{' '}
          {total.installs.value !== null && (
            <>
              {plural(total.installs.value, ['установка', 'установки', 'установок'])} <Change kpi={total.installs} />
            </>
          )}
          {total.revenue.length > 0 && <> · {total.revenueNet ? 'выручка' : 'выручка (часть до комиссии)'} {total.revenue.map(formatMoney).join(' + ')}</>}
          {total.adSpend.length > 0 && <> · реклама {total.adSpend.map(formatMoney).join(' + ')}</>}
        </p>
      )}
      {shown && configured && shown.products.length === 0 && <EmptyRow>Цифр пока нет: первый сбор идёт в ближайшие минуты.</EmptyRow>}
      <div className={cn('flex flex-col gap-4', !data && shown && 'opacity-60')}>
        {shown?.products.map((p) => <ProductCard key={p.projectId ?? p.name} p={p} limit={shown.trialCostLimit} />)}
      </div>
      {shown && <Sources sources={shown.sources} />}
    </Page>
  );
}
