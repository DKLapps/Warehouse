import type { KPI, Money, ProductMetrics } from './metrics';
import type { AppRatings } from './ratings';
import type { BacklogSummary, TaskRow } from './backlog';
import type { ItemKind } from './attention';
import type { BoardView, ProjectView } from './board';
import type { ReleaseRow } from './releases';
import type { StandardSummary } from './standard';

/**
 * The overview page arranged from what /api/board sends: one list of what needs the owner (the
 * service's signals and the tasks the projects' docs mark), the numbers at the top, and a card per
 * project.
 */

export type BoardResponse = BoardView & {
  backlog?: BacklogSummary;
  standard?: StandardSummary;
  /** Each project's apps: App Store, Apple's review, TestFlight. */
  releases?: Record<string, ReleaseRow[]>;
};

/** product: releases, reviews, metrics; tasks: the backlog and the standard. */
export type InboxTab = 'product' | 'tasks';

export interface InboxRow {
  key: string;
  tab: InboxTab;
  /** request: asked or broken; note: the service worked it out; task: a backlog task. */
  level: 'request' | 'note' | 'task';
  project: string;
  title: string;
  sub: string | null;
  kind: string;
  /** How long a service item has waited, in minutes; null for a task. */
  ageMin: number | null;
  /** Days since a task's `updated` day; null for a service item or a task without a date. */
  ageDays: number | null;
  item?: BoardView['attention'][number];
  task?: TaskRow;
}

export const KIND_LABEL: Record<ItemKind, string> = {
  metrics_trial_cost: 'реклама',
  metrics_errors: 'ошибки',
  metrics_drop: 'падение',
  metrics_ads_loss: 'реклама в минус',
  task_stalled: 'задача стоит',
  audit_due: 'аудит',
  standard_issues: 'стандарт',
  review_low: 'отзыв',
  release_rejected: 'отклонено Apple',
  release_waiting: 'выпуск',
  testflight_expiring: 'TestFlight',
  release_behind: 'не в TestFlight',
  build_unsent: 'не отправлено',
};

const TASK_KINDS = new Set<ItemKind>(['task_stalled', 'audit_due', 'standard_issues']);
const tabOf = (kind: ItemKind): InboxTab => (TASK_KINDS.has(kind) ? 'tasks' : 'product');

/** Whole days from a task's `updated` day to today's (UTC) date; null without a readable day. */
function daysSince(day: string | null, now: Date): number | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at)) return null;
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.max(0, Math.round((today - at) / 86_400_000));
}

export function buildInbox(board: BoardResponse, now: Date): InboxRow[] {
  const items: InboxRow[] = board.attention.map((a) => ({
    key: `item:${a.id}`,
    tab: tabOf(a.kind),
    level: a.level,
    project: a.project,
    title: a.text,
    sub: null,
    kind: KIND_LABEL[a.kind] ?? a.kind,
    ageMin: a.ageMin,
    ageDays: null,
    item: a,
  }));
  const tasks: InboxRow[] = (board.backlog?.ownerTasks ?? []).map((t) => ({
    key: `task:${t.repo}/${t.id}`,
    tab: 'tasks',
    level: 'task',
    project: t.project,
    title: t.title,
    sub: t.needsOwner ? `Нужно от вас: ${t.needsOwner}` : null,
    kind: 'задача',
    ageMin: null,
    ageDays: daysSince(t.updated, now),
    task: t,
  }));
  // Requests first, then the tasks (they wait for days, not minutes), then the notes.
  const order = { request: 0, task: 1, note: 2 } as const;
  return [...items, ...tasks].sort((a, b) => order[a.level] - order[b.level]);
}

export interface Kpis {
  requests: number;
  ownerTasks: number;
  openTasks: number;
  inProgress: number;
  ready: number;
  /** Projects the standard checks, and how many of them keep to it. */
  standardChecked: number;
  standardOk: number;
}

export function kpis(board: BoardResponse): Kpis {
  const counts = Object.values(board.backlog?.byProject ?? {});
  const sum = (f: (c: (typeof counts)[number]) => number) => counts.reduce((n, c) => n + f(c), 0);
  const reports = Object.values(board.standard?.byProject ?? {}).filter((r) => r.state !== 'unknown');
  return {
    requests: board.attention.filter((a) => a.level === 'request').length,
    ownerTasks: board.backlog?.ownerTasks.length ?? 0,
    openTasks: sum((c) => c.open),
    inProgress: sum((c) => c.inProgress),
    ready: sum((c) => c.ready),
    standardChecked: reports.length,
    standardOk: reports.filter((r) => r.state === 'ok').length,
  };
}

export interface TaskSegments {
  needsOwner: number;
  inProgress: number;
  ready: number;
  ideas: number;
  other: number;
}

export interface ProjectCard {
  id: string;
  name: string;
  stage: string | null;
  /** The milestone from the passport (`next:`). */
  next: { title: string; date: string | null } | null;
  /** What needs the owner here, by the board's items. */
  requests: number;
  segments: TaskSegments | null;
  openTasks: number;
  /** How the project keeps to the standard; null until a report exists. */
  standard: { state: 'ok' | 'issues' | 'unknown'; issues: number } | null;
  /** The project's apps in the App Store and TestFlight; empty for a project with none. */
  releases: ReleaseRow[];
}

export function projectCards(board: BoardResponse): ProjectCard[] {
  const byProject = board.backlog?.byProject ?? {};
  return board.projects.map((p: ProjectView) => {
    const mine = board.attention.filter((a) => a.project === p.name);
    const docs = byProject[p.id];
    return {
      id: p.id,
      name: p.name,
      stage: docs?.stage ?? null,
      next: docs?.next ?? null,
      requests: mine.filter((a) => a.level === 'request').length,
      segments: docs
        ? {
            needsOwner: docs.needsOwner,
            inProgress: docs.inProgress,
            ready: docs.ready,
            ideas: docs.ideas,
            other: Math.max(0, docs.open - docs.needsOwner - docs.inProgress - docs.ready - docs.ideas),
          }
        : null,
      openTasks: docs?.open ?? 0,
      standard: (() => {
        const r = board.standard?.byProject[p.id];
        return r ? { state: r.state, issues: r.issues } : null;
      })(),
      releases: board.releases?.[p.id] ?? [],
    };
  });
}

/** What a project's card says about its apps' business: the week's numbers, ratings, new reviews. */
export interface ProjectProduct {
  /** App Store installs of the last 7 days, compared with the 7 before; null without sales. */
  installs: KPI<number> | null;
  revenue: Money | null;
  adSpend: Money | null;
  /** Over every app and country of the project, weighed by count; null when nobody rated. */
  rating: { average: number; count: number } | null;
  newReviews: number;
}

/**
 * Per project id: the 7-day summary from /api/metrics (null when it did not load), the ratings and
 * the reviews from /api/feedback.
 */
export function projectProducts(
  metrics: ProductMetrics[] | null,
  ratings: AppRatings[],
  reviews: { projectId: string | null; status: string }[],
): Record<string, ProjectProduct> {
  const out: Record<string, ProjectProduct> = {};
  const of = (id: string) => (out[id] ??= { installs: null, revenue: null, adSpend: null, rating: null, newReviews: 0 });
  for (const p of metrics ?? []) {
    if (!p.projectId) continue;
    const o = of(p.projectId);
    o.installs = p.sources.includes('appstore_sales') ? p.installs : null;
    o.revenue = p.revenue.value;
    o.adSpend = p.adSpend.value;
  }
  const rated = new Map<string, { sum: number; count: number }>();
  for (const r of ratings) {
    if (!r.projectId || r.average === null || r.count === 0) continue;
    const s = rated.get(r.projectId) ?? { sum: 0, count: 0 };
    s.sum += r.average * r.count;
    s.count += r.count;
    rated.set(r.projectId, s);
  }
  for (const [id, s] of rated) of(id).rating = { average: Math.round((s.sum / s.count) * 100) / 100, count: s.count };
  for (const r of reviews) if (r.projectId && r.status === 'new') of(r.projectId).newReviews += 1;
  return out;
}
