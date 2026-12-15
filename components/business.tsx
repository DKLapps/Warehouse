'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { PERIODS, adResult, formatMoney, type KPI, type MetricSource, type Money, type Period, type ProductMetrics } from '@/lib/domain/metrics';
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
  advice: { from: string; to: string; products: { product: string; tips: string[] }[] } | null;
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

/** The change against the period before, coloured by whether that direction is good; nothing for a new number. */
function Change({ kpi, good = 'up' }: { kpi: KPI; good?: 'up' | 'down' | 'neither' }) {
  if (typeof kpi.change !== 'number' || kpi.value === null || kpi.change === 0) return null;
  const up = kpi.change > 0;
  const tone = good === 'neither' ? 'text-muted-foreground' : up === (good === 'up') ? 'text-success' : 'text-destructive';
  return (
    <span className={cn('text-xs', tone)} title="к прошлому периоду">
      {up ? '↑' : '↓'}
      {percent(Math.abs(kpi.change))}
    </span>
  );
}

const show = (v: number | Money | null) => (v === null ? '—' : typeof v === 'number' ? int(v) : formatMoney(v));
const signed = (m: Money) => (m.amount < 0 ? `−${formatMoney({ ...m, amount: -m.amount })}` : m.amount > 0 ? `+${formatMoney(m)}` : formatMoney(m));

const TONE = { success: 'text-success', warning: 'text-warning', destructive: 'text-destructive' } as const;

/** One of the three or four numbers a product leads with. */
function Headline({
  label,
  value,
  change,
  hint,
  tone,
}: {
  label: string;
  value: string;
  change?: React.ReactNode;
  hint?: React.ReactNode;
  tone?: keyof typeof TONE;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2.5" data-testid="metric-tile">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="flex items-baseline gap-2">
        <span className={cn('text-2xl font-semibold', tone && TONE[tone])}>{value}</span>
        {change}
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

const available = (p: ProductMetrics) => (Object.keys(SERIES) as Series[]).filter((k) => p.sources.includes(SERIES[k].source));

function DailyChart({ p }: { p: ProductMetrics }) {
  const shown = available(p);
  const [picked, setPicked] = useState<Series>(shown[0] ?? 'installs');
  const series = shown.includes(picked) ? picked : (shown[0] ?? 'installs');
  if (shown.length === 0) return null;
  const currency = (series === 'revenue' ? p.revenue.value?.currency : p.adSpend.value?.currency) ?? 'USD';
  const config: ChartConfig = { [series]: { label: SERIES[series].label, color: 'var(--chart-1)' } };
  const data = p.daily.map((d) => ({ ...d, label: day(d.day) }));
  return (
    <section data-testid="metrics-chart" className="flex flex-col gap-2" aria-label="По дням">
      <h3 className="text-sm font-medium">По дням</h3>
      <span className="flex flex-wrap gap-1.5" role="group" aria-label="Что на графике">
        {shown.map((k) => (
          <Pill key={k} small active={series === k} onClick={() => setPicked(k)}>
            {SERIES[k].label}
          </Pill>
        ))}
      </span>
      <ChartContainer config={config} className="aspect-auto h-44 w-full">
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
    </section>
  );
}

function DailyTable({ p }: { p: ProductMetrics }) {
  const shown = available(p);
  const cell = (d: ProductMetrics['daily'][number], k: Series) =>
    SERIES[k].money ? formatMoney({ amount: d[k], currency: k === 'revenue' ? (p.revenue.value?.currency ?? 'USD') : (p.adSpend.value?.currency ?? 'USD') }) : int(d[k]);
  if (shown.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 text-left font-normal">День</th>
            {shown.map((k) => (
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
              {shown.map((k) => (
                <td key={k} className="py-1 pl-2 text-right">
                  {cell(d, k)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Step {
  label: string;
  value: number | null;
  /** The share that came on from the step before, and what it is a share of. */
  rate?: number | null;
  of?: string;
  /** Said in place of «<share> <of>», when the share needs its own words. */
  note?: string;
}

/** A funnel as a list: each step's count, and a bar with the share that went on from the step before. */
function Steps({ steps, label, testid }: { steps: Step[]; label: string; testid?: string }) {
  return (
    <ol className="flex flex-col gap-3" aria-label={label} data-testid={testid}>
      {steps.map((s) => (
        <li key={s.label} className="flex flex-col gap-1">
          <span className="flex items-baseline justify-between gap-3">
            <span>{s.label}</span>
            <span className="font-semibold tabular-nums">{s.value === null ? '—' : int(s.value)}</span>
          </span>
          {s.rate !== undefined && (
            <>
              <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                <span className="block h-full rounded-full bg-chart-1" style={{ width: `${s.rate === null ? 0 : Math.max(1, Math.min(100, s.rate * 100))}%` }} />
              </span>
              <span className="text-xs text-muted-foreground">
                {s.note ?? `${s.rate === null ? '—' : percent(s.rate)} ${s.of ?? ''}`}
              </span>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The way from an ad to a payment, as far as the product's sources see it. */
function paySteps(p: ProductMetrics): Step[] {
  const has = (s: MetricSource) => p.sources.includes(s);
  const ads = has('apple_ads');
  const store = has('appstore_sales');
  const steps: Step[] = [];
  if (ads) {
    steps.push({ label: 'Увидели рекламу', value: p.adImpressions.value });
    steps.push({ label: 'Нажали на рекламу', value: p.adTaps.value, rate: p.tapRate, of: 'увидевших' });
  }
  if (store) {
    steps.push(
      ads
        ? {
            label: 'Установили',
            value: p.installs.value,
            rate: p.tapToInstall,
            note: `из рекламы ${int(p.adInstalls.value ?? 0)}, это ${p.tapToInstall === null ? '—' : percent(p.tapToInstall)} нажавших`,
          }
        : { label: 'Установили', value: p.installs.value },
    );
  } else if (ads) {
    steps.push({ label: 'Установили из рекламы', value: p.adInstalls.value, rate: p.tapToInstall, of: 'нажавших' });
  }
  if (has('revenuecat')) {
    steps.push(
      store ? { label: 'Начали пробный период', value: p.trials.value, rate: p.installToTrial, of: 'установивших' } : { label: 'Начали пробный период', value: p.trials.value },
    );
    steps.push({ label: 'Оплатили', value: p.paid.value, rate: p.trialToPaid, of: 'пробных' });
  }
  return steps;
}

/** Claude's tips for one product: the week they are about, one line each. */
function Advice({ tips, from, to }: { tips: string[]; from: string; to: string }) {
  const day = (d: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${d}T00:00:00Z`));
  return (
    <section className="flex flex-col gap-2 text-sm" data-testid="metrics-advice" aria-label="Советы Claude">
      <h3 className="font-medium">
        Советы Claude <span className="font-normal text-muted-foreground">по неделе {day(from)} – {day(to)}</span>
      </h3>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {tips.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

function ProductCard({ p, limit, advice }: { p: ProductMetrics; limit: number | null; advice: MetricsResponse['advice'] }) {
  const tips = advice?.products.find((a) => a.product === p.name)?.tips ?? [];
  const has = (s: MetricSource) => p.sources.includes(s);
  const rc = has('revenuecat');
  const ads = has('apple_ads');
  const missing = (['appstore_sales', 'revenuecat', 'apple_ads', 'posthog'] as MetricSource[]).filter((s) => !has(s));
  const prices: { label: string; value: string; warn?: boolean }[] = [];
  if (p.costPerInstall) prices.push({ label: 'Установка из рекламы', value: formatMoney(p.costPerInstall) });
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
  const result = adResult(p);

  const lead: React.ReactNode[] = [];
  if (rc)
    lead.push(
      <Headline key="rev" label="Выручка" value={show(p.revenue.value)} change={<Change kpi={p.revenue} />} hint={p.revenue.net ? 'после комиссии Apple' : 'до комиссии Apple'} />,
    );
  if (ads)
    lead.push(
      <Headline
        key="ads"
        label="Реклама"
        value={show(p.adSpend.value)}
        change={<Change kpi={p.adSpend} good="neither" />}
        hint={roas !== null && rc ? <span className={roas >= 1 ? 'text-success' : 'text-warning'}>окупилась на {percent(roas)}</span> : undefined}
      />,
    );
  if (rc && result)
    lead.push(
      <Headline key="res" label="Итог" value={signed(result)} tone={result.amount < 0 ? 'destructive' : result.amount > 0 ? 'success' : undefined} hint="выручка минус реклама" />,
    );
  if (rc)
    lead.push(
      <Headline
        key="mrr"
        label="MRR"
        value={show(p.mrr.value)}
        change={<Change kpi={p.mrr} />}
        hint={p.actives.value !== null ? plural(p.actives.value, ['активная подписка', 'активные подписки', 'активных подписок']) : undefined}
      />,
    );
  if (!rc && has('appstore_sales')) lead.push(<Headline key="inst" label="Установки" value={show(p.installs.value)} change={<Change kpi={p.installs} />} />);
  if (has('posthog') && lead.length < 4)
    lead.push(<Headline key="act" label="Активных в день" value={show(p.appActive.value)} change={<Change kpi={p.appActive} />} hint="в среднем" />);

  const steps = paySteps(p);
  // A single step is a number, not a way: the headline already says it.
  const funnel = steps.length > 1;
  const inApp: Step[] = has('posthog')
    ? [
        { label: 'Новые пользователи', value: p.appNewUsers.value },
        { label: 'Прошли онбординг', value: p.appOnboarded.value, rate: p.onboardRate, of: 'новых' },
        { label: 'Увидели paywall', value: p.appPaywall.value, rate: p.paywallRate, of: 'новых' },
      ]
    : [];

  return (
    <Card size="sm" data-testid="metrics-product">
      <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
        <CardTitle>
          <h2 className="text-base font-medium">{p.name}</h2>
        </CardTitle>
        {behind.length > 0 && (
          <span className="text-xs text-muted-foreground" data-testid="metrics-behind">
            {behind.join(' · ')}
          </span>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {lead.length > 0 && <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{lead}</div>}
        <div className={cn('grid gap-6', funnel && 'lg:grid-cols-2')}>
          {funnel && (
            <section className="flex flex-col gap-3" data-testid="metrics-funnel" aria-label="Путь до оплаты">
              <h3 className="text-sm font-medium">Путь до оплаты</h3>
              <Steps steps={steps} label="Путь до оплаты" />
            </section>
          )}
          <DailyChart p={p} />
        </div>
        {advice && tips.length > 0 && <Advice tips={tips} from={advice.from} to={advice.to} />}
        <details className="group text-sm" data-testid="metrics-more">
          <summary className="cursor-pointer text-muted-foreground">Подробнее</summary>
          <div className="mt-3 grid grid-cols-1 gap-6 lg:grid-cols-2 [&>*]:min-w-0">
            {prices.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Сколько стоил пользователь из рекламы</h3>
                <dl className="flex flex-col gap-1" data-testid="metrics-prices">
                  {prices.map((x) => (
                    <div key={x.label} className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted-foreground">{x.label}</dt>
                      <dd className={cn('font-medium tabular-nums', x.warn && 'text-warning')}>{x.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            {inApp.length > 0 && (
              <section className="flex flex-col gap-3" data-testid="metrics-app">
                <h3 className="text-sm font-medium">В приложении (PostHog)</h3>
                <Steps steps={inApp} label="В приложении" />
                <dl className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-muted-foreground">Активных в день, в среднем</dt>
                    <dd className="font-medium tabular-nums">{show(p.appActive.value)}</dd>
                  </div>
                  {(
                    [
                      ['Вернулись на 1-й день', p.retention.d1],
                      ['Вернулись на 7-й день', p.retention.d7],
                      ['Вернулись на 30-й день', p.retention.d30],
                    ] as const
                  ).map(([label, k]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3" data-testid="metrics-retention">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="flex items-baseline gap-2 font-medium tabular-nums">
                        <Change kpi={k} />
                        {k.value === null ? '—' : percent(k.value)}
                      </dd>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-muted-foreground">Ошибки в приложении</dt>
                    <dd className={cn('font-medium tabular-nums', (p.appErrors.value ?? 0) > 0 && 'text-destructive')}>{show(p.appErrors.value)}</dd>
                  </div>
                </dl>
              </section>
            )}
            <section className="flex flex-col gap-2 lg:col-span-2">
              <h3 className="text-sm font-medium">По дням таблицей</h3>
              <DailyTable p={p} />
            </section>
            <div className="flex flex-col gap-1 text-xs text-muted-foreground lg:col-span-2">
              {ads && has('appstore_sales') && (
                <p>Apple Ads считает установку в день нажатия и вместе с повторными, App Store — в день загрузки, поэтому числа могут не сойтись.</p>
              )}
              {p.redownloads.value ? <p>Повторных установок: {int(p.redownloads.value)}.</p> : null}
              {missing.length > 0 && <p>Не подключены: {missing.map((s) => SOURCE_NAME[s]).join(', ')}.</p>}
            </div>
          </div>
        </details>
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
        {shown?.products.map((p) => <ProductCard key={p.projectId ?? p.name} p={p} limit={shown.trialCostLimit} advice={shown.advice ?? null} />)}
      </div>
      {shown && <Sources sources={shown.sources} />}
    </Page>
  );
}
