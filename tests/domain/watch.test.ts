import { describe, expect, it } from 'vitest';
import type { TaskRow } from '@/lib/domain/backlog';
import type { StandardReport } from '@/lib/domain/standard';
import type { PullRequest, Repo } from '@/lib/domain/types';
import { WATCH, watchAlerts } from '@/lib/domain/watch';

const NOW = new Date('2026-12-08T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const day = (n: number) => daysAgo(n).toISOString().slice(0, 10);
const repos: Repo[] = [{ fullName: 'o/a', projectId: 'p-a', defaultBranch: 'main' }];

const task = (over: Partial<TaskRow>): TaskRow => ({
  id: '2026-11-20-x', project: 'A', projectId: 'p-a', repo: 'o/a', title: 'Задача', status: 'in-progress', type: 'chore',
  priority: 2, size: 'm', needsOwner: null, plan: null, branch: 'claude/x', pr: null, updated: day(10), body: '',
  url: 'https://github.com/o/a/blob/main/docs/backlog/2026-11-20-x.md', ...over,
});

const pr = (over: Partial<PullRequest>): PullRequest => ({
    repo: 'o/a', number: 5, title: 'Fix', state: 'open', draft: false, branch: 'claude/y', headSha: 's', checks: 'pending',
    mergeable: null, sessionId: null, openedAt: daysAgo(6), updatedAt: daysAgo(5), ...over,
  });

const checked = { state: 'ok', issues: 0, checks: [], deviations: [], checkedAt: NOW.toISOString() } as StandardReport;
const empty = { tasks: [], prs: [], repos, standard: { byProject: { 'p-z': checked }, lastAudit: day(3) } };

describe('watchAlerts', () => {
  it('notes a task in progress nobody moved for a week', () => {
    const out = watchAlerts({ ...empty, tasks: [task({})] }, NOW);
    expect(out).toEqual([
      expect.objectContaining({ key: 'watch:task:o/a:2026-11-20-x', kind: 'task_stalled', level: 'note', projectId: 'p-a', repo: 'o/a' }),
    ]);
    expect(out[0]!.text).toContain('Задача');
    // The age is the inbox's to show: a count of days in the text would reopen a dismissed note daily.
    expect(out[0]!.text).not.toMatch(/\d+ дн/);
    expect(out[0]!.since).toEqual(new Date(`${day(10)}T00:00:00Z`));
  });

  it('leaves a task alone while it is fresh, not in progress, or its PR moves', () => {
    expect(watchAlerts({ ...empty, tasks: [task({ updated: day(WATCH.taskDays - 1) })] }, NOW)).toEqual([]);
    expect(watchAlerts({ ...empty, tasks: [task({ status: 'ready' })] }, NOW)).toEqual([]);
    const moving = pr({ branch: 'claude/x', updatedAt: daysAgo(1) });
    expect(watchAlerts({ ...empty, tasks: [task({})], prs: [moving] }, NOW)).toEqual([]);
    const byNumber = pr({ number: 9, branch: 'other', updatedAt: daysAgo(1) });
    expect(watchAlerts({ ...empty, tasks: [task({ pr: 9, branch: null })], prs: [byNumber] }, NOW)).toEqual([]);
  });

  it('notes an open PR that has not moved for days, unless another item already speaks for it', () => {
    const out = watchAlerts({ ...empty, prs: [pr({})] }, NOW);
    expect(out).toEqual([expect.objectContaining({ key: 'watch:pr:o/a#5', kind: 'pr_stalled', pr: { repo: 'o/a', number: 5 } })]);
    expect(out[0]!.text).toContain('PR #5 Fix');
    expect(watchAlerts({ ...empty, prs: [pr({ checks: 'failure' })] }, NOW)).toEqual([]);
    expect(watchAlerts({ ...empty, prs: [pr({ checks: 'success', mergeable: true })] }, NOW)).toEqual([]);
    expect(watchAlerts({ ...empty, prs: [pr({ updatedAt: daysAgo(1) })] }, NOW)).toEqual([]);
    expect(watchAlerts({ ...empty, prs: [pr({ state: 'closed' })] }, NOW)).toEqual([]);
    expect(watchAlerts({ ...empty, prs: [pr({ draft: true })] }, NOW)[0]!.text).toContain('черновик');
  });

  it('notes an audit that is overdue, or never was', () => {
    const late = watchAlerts({ ...empty, standard: { ...empty.standard, lastAudit: day(40) } }, NOW);
    expect(late).toEqual([expect.objectContaining({ key: 'watch:audit', kind: 'audit_due', projectId: null })]);
    expect(late[0]!.text).toContain(day(40));
    expect(watchAlerts({ ...empty, standard: { ...empty.standard, lastAudit: null } }, NOW)[0]!.text).toContain('не проводился');
  });

  it('says nothing of the standard before the service has checked a single repository', () => {
    const unknown = { ...checked, state: 'issues', issues: 1, checkedAt: null } as StandardReport;
    expect(watchAlerts({ ...empty, standard: { byProject: { 'p-a': unknown }, lastAudit: null } }, NOW)).toEqual([]);
  });

  it('notes a project with issues against the standard, with their count', () => {
    const report = { ...checked, state: 'issues', issues: 2 } as StandardReport;
    const ok = { ...report, state: 'ok', issues: 0 } as StandardReport;
    const out = watchAlerts({ ...empty, standard: { byProject: { 'p-a': report, 'p-b': ok }, lastAudit: day(1) } }, NOW);
    expect(out).toEqual([expect.objectContaining({ key: 'watch:standard:p-a', kind: 'standard_issues', projectId: 'p-a' })]);
    expect(out[0]!.text).toContain('2 замечания');
  });
});
