/**
 * The watchdog: work that has gone quiet without anyone saying so. A task «в работе» nobody has
 * touched for a week, a PR that sits open with nothing to do on it, an audit that is overdue, a
 * project that has drifted from the standard. Each becomes a note in «Ждёт вас»: nothing here is a
 * request, it is something the owner would otherwise only find by looking. The texts carry no
 * running count of days (the inbox shows the age from `since`): a dismissed note comes back only
 * when its text changes. Pure; `recompute` gathers the facts.
 */
import { plural } from '@/components/format';
import type { DesiredItem } from './attention';
import type { TaskRow } from './backlog';
import type { StandardSummary } from './standard';
import type { PullRequest, Repo } from './types';

/** How many days of quiet make each kind of work stalled. */
export const WATCH = { taskDays: 7, prDays: 3, auditDays: 30 } as const;

const DAY = 86_400_000;
const daysSince = (from: Date, now: Date) => Math.floor((now.getTime() - from.getTime()) / DAY);
const parseDay = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null);

export interface WatchInput {
  tasks: TaskRow[];
  prs: PullRequest[];
  repos: Repo[];
  standard: StandardSummary | null;
}

export function watchAlerts(input: WatchInput, now: Date): DesiredItem[] {
  const projectOf = new Map(input.repos.map((r) => [r.fullName, r.projectId]));
  const items: DesiredItem[] = [];
  const note = { level: 'note' as const, sessionId: null, pr: null };

  // A PR that moved lately speaks for its task: the work goes on there.
  const moving = input.prs.filter((p) => daysSince(p.updatedAt, now) < WATCH.taskDays);
  for (const t of input.tasks) {
    if (t.status !== 'in-progress') continue;
    const updated = parseDay(t.updated);
    if (!updated) continue;
    const quiet = daysSince(updated, now);
    if (quiet < WATCH.taskDays) continue;
    if (moving.some((p) => p.repo === t.repo && ((t.branch && p.branch === t.branch) || (t.pr !== null && p.number === t.pr)))) continue;
    items.push({
      ...note,
      key: `watch:task:${t.repo}:${t.id}`,
      kind: 'task_stalled',
      projectId: t.projectId,
      repo: t.repo,
      text: `задача в работе без движения: ${t.title}`,
      since: updated,
    });
  }

  for (const p of input.prs) {
    if (p.state !== 'open') continue;
    // A red PR or one ready to merge is already an item of its own.
    if (p.checks === 'failure' || (p.checks === 'success' && p.mergeable === true)) continue;
    const quiet = daysSince(p.updatedAt, now);
    if (quiet < WATCH.prDays) continue;
    items.push({
      ...note,
      key: `watch:pr:${p.repo}#${p.number}`,
      kind: 'pr_stalled',
      projectId: projectOf.get(p.repo) ?? null,
      repo: p.repo,
      sessionId: p.sessionId,
      pr: { repo: p.repo, number: p.number },
      text: `PR #${p.number} ${p.title}${p.draft ? ' (черновик)' : ''} — без движения`,
      since: p.updatedAt,
    });
  }

  // Until the service has checked a repository it knows nothing about the standard: it stays quiet.
  const checked = input.standard && Object.values(input.standard.byProject).some((r) => r.checkedAt !== null);
  if (input.standard && checked) {
    const last = parseDay(input.standard.lastAudit);
    if (!last || daysSince(last, now) >= WATCH.auditDays) {
      items.push({
        ...note,
        key: 'watch:audit',
        kind: 'audit_due',
        projectId: null,
        repo: null,
        text: last
          ? `аудит по гайдлайнам не проводился с ${input.standard.lastAudit}`
          : 'аудит по гайдлайнам ещё не проводился',
        since: last ?? now,
      });
    }
    for (const [projectId, report] of Object.entries(input.standard.byProject)) {
      if (report.state !== 'issues' || report.checkedAt === null) continue;
      items.push({
        ...note,
        key: `watch:standard:${projectId}`,
        kind: 'standard_issues',
        projectId,
        repo: null,
        text: `проект отступил от стандарта: ${plural(report.issues, ['замечание', 'замечания', 'замечаний'])}`,
        since: report.checkedAt ? new Date(report.checkedAt) : now,
      });
    }
  }
  return items;
}
