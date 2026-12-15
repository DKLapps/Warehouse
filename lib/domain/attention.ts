/**
 * What the service puts in front of the owner: product signals (releases, reviews, metrics, the
 * standard), each an item that lives until its cause is gone.
 */
import { formatMoney, type Money } from './metrics';

export type ItemKind =
  | 'metrics_trial_cost'
  | 'metrics_errors'
  | 'metrics_drop'
  | 'metrics_ads_loss'
  | 'task_stalled'
  | 'audit_due'
  | 'standard_issues'
  | 'review_low'
  | 'release_rejected'
  | 'release_waiting'
  | 'testflight_expiring'
  | 'release_behind'
  | 'build_unsent';

/** request: the owner was asked, or something is broken. note: the service worked it out itself. */
export type ItemLevel = 'request' | 'note';

export interface DesiredItem {
  key: string;
  kind: ItemKind;
  level: ItemLevel;
  projectId: string | null;
  text: string;
  sessionId: string | null;
  pr: { repo: string; number: number } | null;
  repo: string | null;
  since: Date;
}

/** A trial dearer than the limit over the last 7 days: a note per product, gone once it is cheaper. */
export function metricsAlerts(
  alerts: { projectId: string | null; name: string; cost: Money }[],
  limit: number,
  since: Date,
): DesiredItem[] {
  return alerts.map((a) => ({
    key: `metrics:trial-cost:${a.projectId ?? a.name}`,
    kind: 'metrics_trial_cost',
    level: 'note',
    projectId: a.projectId,
    text: `Пробный за 7 дней стоит ${formatMoney(a.cost)} — дороже порога ${formatMoney({ amount: limit, currency: a.cost.currency })}`,
    sessionId: null,
    pr: null,
    repo: null,
    since,
  }));
}
