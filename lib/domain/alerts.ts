/**
 * Alarms about the products' numbers: errors that jumped, installs or revenue that fell, ads that
 * cost more than everything earned. Each is a request, so Telegram gets it at once (outside quiet
 * hours, in the morning digest otherwise). Texts carry no exact figures that drift from day to
 * day: a dismissed alarm comes back only when it gets worse. Pure: the caller gives the rows.
 */
import { plural } from '@/components/format';
import type { DesiredItem } from './attention';
import { addDays, adResult, isoDay, type MetricDay, type Owner, type ProductMetrics } from './metrics';

/** Thresholds of the alarms. */
export const ALERTS = {
  /** Errors of the last day: at least this many, and this many times the average of the 7 before. */
  errorsMin: 20,
  errorsTimes: 3,
  /** A fall of the week against the week before, from this share. */
  dropShare: 0.4,
  /** Installs and revenue of the week before must be at least this, or a fall says too little. */
  installsMin: 20,
  revenueMin: 20,
  /** Ads that cost more than everything earned, from this spend over the week. */
  adSpendMin: 10,
} as const;

const item = (key: string, kind: DesiredItem['kind'], projectId: string | null, text: string, since: Date): DesiredItem => ({
  key,
  kind,
  level: 'request',
  projectId,
  text,
  sessionId: null,
  pr: null,
  repo: null,
  since,
});

/** «на 40 %+», «на 60 %+», «на 80 %+»: the fall in steps, so the text holds while it does not get worse. */
function dropStep(change: number): string {
  const fall = -change;
  const step = fall >= 0.8 ? 80 : fall >= 0.6 ? 60 : 40;
  return `на ${step} %+`;
}

/**
 * Errors of yesterday (PostHog `app_errors`) per product, against the average day of the seven
 * before. The key holds the day: tomorrow's calm day closes it by itself.
 */
export function errorAlerts(rows: MetricDay[], owner: Owner, now: Date): DesiredItem[] {
  const day = addDays(isoDay(now), -1);
  const from = addDays(day, -7);
  const groups = new Map<string, { projectId: string | null; name: string; last: number; before: number; seen: boolean }>();
  for (const r of rows) {
    if (r.metric !== 'app_errors' || r.day < from || r.day > day) continue;
    const o = owner(r.app);
    const key = o.projectId ?? `app:${r.app}`;
    const g = groups.get(key) ?? { ...o, last: 0, before: 0, seen: false };
    groups.set(key, g);
    if (r.day === day) {
      g.last += r.value;
      g.seen = true;
    } else g.before += r.value;
  }
  const out: DesiredItem[] = [];
  for (const [key, g] of groups) {
    if (!g.seen) continue;
    const avg = g.before / 7;
    if (g.last < ALERTS.errorsMin || g.last < ALERTS.errorsTimes * Math.max(avg, 1)) continue;
    const times = avg >= 1 ? `в ${plural(Math.floor(g.last / avg), ['раз', 'раза', 'раз'])} больше обычного` : 'обычно их почти нет';
    out.push(item(`metrics:errors:${key}:${day}`, 'metrics_errors', g.projectId, `Всплеск ошибок вчера: ${g.last}, ${times}`, now));
  }
  return out;
}

/** Installs and revenue that fell over the week, ads in the red. `products` is a 7-day summary. */
export function weekAlerts(products: ProductMetrics[], now: Date): DesiredItem[] {
  const out: DesiredItem[] = [];
  for (const p of products) {
    const key = p.projectId ?? p.name;
    const i = p.installs;
    if (typeof i.change === 'number' && i.change <= -ALERTS.dropShare && (i.previous ?? 0) >= ALERTS.installsMin) {
      out.push(item(`metrics:installs-drop:${key}`, 'metrics_drop', p.projectId, `Установки за неделю упали ${dropStep(i.change)} к прошлой`, now));
    }
    const r = p.revenue;
    if (typeof r.change === 'number' && r.change <= -ALERTS.dropShare && (r.previous?.amount ?? 0) >= ALERTS.revenueMin) {
      out.push(item(`metrics:revenue-drop:${key}`, 'metrics_drop', p.projectId, `Выручка за неделю упала ${dropStep(r.change)} к прошлой`, now));
    }
    const result = adResult(p);
    if (result && result.amount < 0 && (p.adSpend.value?.amount ?? 0) >= ALERTS.adSpendMin) {
      out.push(item(`metrics:ads-loss:${key}`, 'metrics_ads_loss', p.projectId, 'Реклама за неделю в минусе: потрачено больше, чем вся выручка', now));
    }
  }
  return out;
}
