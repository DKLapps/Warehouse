import { describe, expect, it } from 'vitest';
import type { TaskRow } from '@/lib/domain/backlog';
import { managerAlerts } from '@/lib/domain/attention';
import { managerView } from '@/lib/api/manager';
import {
  claudeLinks,
  holdsSlot,
  holdsTask,
  launchPrompt,
  planLaunches,
  taskWord,
  type Launch,
  type ManagerInput,
} from '@/lib/domain/manager';
import { NOW, minutesAgo } from '../helpers/factories';

const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: '2026-11-26-stale-doc-paths',
  project: 'Dalada',
  projectId: 'p-dalada',
  repo: 'dkicekeeper/Dalada',
  title: 'Устаревшие пути в документах',
  status: 'ready',
  type: 'chore',
  priority: 2,
  size: 's',
  needsOwner: null,
  plan: null,
  branch: null,
  pr: null,
  updated: '2026-11-26',
  body: '',
  url: 'https://github.com/dkicekeeper/Dalada/blob/main/docs/backlog/2026-11-26-stale-doc-paths.md',
  ...over,
});

const launch = (over: Partial<Launch> = {}): Launch => ({
  id: 'l1',
  repo: 'dkicekeeper/Dalada',
  taskId: '2026-11-26-stale-doc-paths',
  title: 'Устаревшие пути в документах',
  projectId: 'p-dalada',
  status: 'started',
  createdAt: minutesAgo(60),
  claimedAt: minutesAgo(60),
  startedAt: minutesAgo(59),
  sessionId: 'session_abc',
  error: null,
  ...over,
});

const input = (over: Partial<ManagerInput> = {}): ManagerInput => ({
  tasks: [task()],
  launches: [],
  openPrs: [],
  sessions: [],
  macRepos: new Set(),
  macWaiting: false,
  ...over,
});
const AUTO = { mode: 'auto' as const, dailyLimit: 2, concurrentLimit: 2 };
const PROPOSE = { ...AUTO, mode: 'propose' as const };
const ids = (c: { task: TaskRow }[]) => c.map((x) => x.task.id);

describe('taskWord', () => {
  it('is the id without its date', () => {
    expect(taskWord('2026-11-26-stale-doc-paths')).toBe('stale-doc-paths');
    expect(taskWord('no-date')).toBe('no-date');
  });
});

describe('planLaunches: which tasks qualify', () => {
  it('a ready task of size s or m with nothing in its way is a candidate', () => {
    const plan = planLaunches(input({ tasks: [task(), task({ id: '2026-11-27-other', size: 'm' })] }), AUTO, NOW);
    expect(ids(plan.candidates)).toEqual(['2026-11-26-stale-doc-paths', '2026-11-27-other']);
  });

  it.each([
    ['an idea', { status: 'idea' }],
    ['a blocked task', { status: 'blocked' }],
    ['a task that waits for the owner', { needsOwner: 'решить' }],
    ['a task with a branch', { branch: 'claude/x' }],
    ['a task with a PR', { pr: 12 }],
    ['size l', { size: 'l' }],
    ['no size', { size: null }],
  ])('%s is not', (_n, over) => {
    expect(planLaunches(input({ tasks: [task(over as Partial<TaskRow>)] }), AUTO, NOW).candidates).toEqual([]);
  });

  it('a task someone took by hand (an open PR with its word) is skipped, with the reason', () => {
    const plan = planLaunches(
      input({ openPrs: [{ repo: 'dkicekeeper/Dalada', branch: 'claude/stale-doc-paths-x1', title: 'Fix', number: 7 }] }),
      AUTO,
      NOW,
    );
    expect(plan.candidates).toEqual([]);
    expect(plan.skipped).toEqual([{ task: expect.objectContaining({ id: '2026-11-26-stale-doc-paths' }), reason: 'в работе: PR #7' }]);
  });

  it('a short word does not match any PR that happens to contain it', () => {
    const plan = planLaunches(
      input({ tasks: [task({ id: '2026-11-26-ui' })], openPrs: [{ repo: 'dkicekeeper/Dalada', branch: 'claude/build-fix', title: 'Fix UI', number: 3 }] }),
      AUTO,
      NOW,
    );
    expect(plan.candidates).toHaveLength(1);
  });

  it('a PR in another repository with the same word does not count', () => {
    const plan = planLaunches(input({ openPrs: [{ repo: 'dkicekeeper/Tenra', branch: 'claude/stale-doc-paths', title: '', number: 1 }] }), AUTO, NOW);
    expect(plan.candidates).toHaveLength(1);
  });

  it('a repository that builds on macOS waits while the macOS queue has someone waiting', () => {
    const base = { macRepos: new Set(['dkicekeeper/Dalada']) };
    expect(planLaunches(input({ ...base, macWaiting: true }), AUTO, NOW).skipped[0]?.reason).toBe('ждёт очередь macOS');
    expect(planLaunches(input({ ...base, macWaiting: false }), AUTO, NOW).candidates).toHaveLength(1);
  });

  it('a task with a live launch is not offered again', () => {
    const plan = planLaunches(input({ launches: [launch()] }), AUTO, NOW);
    expect(plan.candidates).toEqual([]);
    expect(plan.running).toHaveLength(1);
  });

  it('a task the owner put off is not offered for 14 days', () => {
    const off = (days: number) => launch({ status: 'dismissed', createdAt: minutesAgo(days * 1440), claimedAt: null, startedAt: null, sessionId: null });
    expect(planLaunches(input({ launches: [off(3)] }), AUTO, NOW).candidates).toEqual([]);
    expect(planLaunches(input({ launches: [off(15)] }), AUTO, NOW).candidates).toHaveLength(1);
  });
});

describe('planLaunches: order and limits', () => {
  const t = (project: string, id: string, priority: number) =>
    task({ id, priority, projectId: `p-${project}`, project, repo: `dkicekeeper/${project}` });

  it('by priority, then one per project in turn, then the older first', () => {
    const plan = planLaunches(
      input({
        tasks: [t('Tenra', '2026-11-20-b', 2), t('Tenra', '2026-11-19-a', 2), t('Dalada', '2026-11-25-c', 2), t('Platina', '2026-11-26-d', 1)],
      }),
      { ...AUTO, dailyLimit: 9, concurrentLimit: 9 },
      NOW,
    );
    expect(ids(plan.candidates)).toEqual(['2026-11-26-d', '2026-11-19-a', '2026-11-25-c', '2026-11-20-b']);
  });

  it('auto takes up to the daily and concurrent limits, one per project', () => {
    const tasks = [t('Tenra', '2026-11-19-a', 2), t('Tenra', '2026-11-20-b', 2), t('Dalada', '2026-11-25-c', 2), t('Platina', '2026-11-26-d', 2)];
    expect(ids(planLaunches(input({ tasks }), AUTO, NOW).toClaim)).toEqual(['2026-11-19-a', '2026-11-25-c']);
    // One started today already: one more.
    const today = launch({ repo: 'dkicekeeper/X', taskId: 'gone', projectId: 'p-x', startedAt: minutesAgo(30), claimedAt: minutesAgo(31), status: 'started' });
    const sessions = [{ id: 'session_abc', state: 'done' as const, archived: false }];
    expect(planLaunches(input({ tasks, launches: [today], sessions }), AUTO, NOW).toClaim).toHaveLength(1);
  });

  it('a project with a manager session going gets no second one', () => {
    const tasks = [t('Dalada', '2026-11-25-c', 2), t('Dalada', '2026-11-26-e', 2)];
    const busy = launch({ taskId: '2026-11-25-c', repo: 'dkicekeeper/Dalada', projectId: 'p-Dalada' });
    const plan = planLaunches(input({ tasks, launches: [busy] }), AUTO, NOW);
    expect(plan.toClaim).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toContain('у проекта уже идёт сессия менеджера');
  });

  it('propose claims only what the owner approved; off claims nothing', () => {
    const approved = launch({ status: 'approved', claimedAt: null, startedAt: null, sessionId: null });
    const plan = planLaunches(input({ tasks: [task(), task({ id: '2026-11-27-other' })], launches: [approved] }), PROPOSE, NOW);
    expect(ids(plan.toClaim)).toEqual(['2026-11-26-stale-doc-paths']);
    expect(plan.toClaim[0]?.launch?.id).toBe('l1');
    expect(ids(plan.candidates)).toEqual(['2026-11-26-stale-doc-paths', '2026-11-27-other']);
    expect(planLaunches(input({ launches: [approved] }), { ...AUTO, mode: 'off' }, NOW).toClaim).toEqual([]);
  });
});

describe('holdsTask and holdsSlot', () => {
  const open = new Set(['dkicekeeper/Dalada:2026-11-26-stale-doc-paths']);

  it('a launch holds its task while the task is open, however long its PR waits', () => {
    expect(holdsTask(launch({ startedAt: minutesAgo(10 * 1440) }), open, NOW)).toBe(true);
    expect(holdsTask(launch(), new Set(), NOW)).toBe(false);
  });

  it('a claim that never started holds the task for an hour only', () => {
    const claimed = (min: number) => launch({ status: 'claimed', claimedAt: minutesAgo(min), startedAt: null, sessionId: null });
    expect(holdsTask(claimed(30), open, NOW)).toBe(true);
    expect(holdsTask(claimed(61), open, NOW)).toBe(false);
  });

  it('a session that waits for the owner (its PR, or a question) frees its slot', () => {
    expect(holdsSlot(launch(), [{ id: 'session_abc', state: 'needs_owner', archived: false }], open, NOW)).toBe(false);
  });

  it('a slot is free once the session is done or archived, or after three days', () => {
    const live = [{ id: 'session_abc', state: 'working' as const, archived: false }];
    expect(holdsSlot(launch(), live, open, NOW)).toBe(true);
    expect(holdsSlot(launch(), [{ ...live[0]!, state: 'done' }], open, NOW)).toBe(false);
    expect(holdsSlot(launch(), [{ ...live[0]!, archived: true }], open, NOW)).toBe(false);
    expect(holdsSlot(launch({ startedAt: minutesAgo(3 * 1440 + 1) }), live, open, NOW)).toBe(false);
    expect(holdsSlot(launch({ status: 'approved', startedAt: null }), live, open, NOW)).toBe(false);
  });

  it('what the owner started by hand holds the task but no slot: the owner keeps count of those', () => {
    const byOwner = launch({ claimedAt: null, sessionId: null, startedAt: minutesAgo(5) });
    expect(holdsTask(byOwner, open, NOW)).toBe(true);
    expect(holdsSlot(byOwner, [], open, NOW)).toBe(false);
    const plan = planLaunches(input({ tasks: [task(), task({ id: '2026-11-27-other-thing', title: 'Другая' })], launches: [byOwner] }), AUTO, NOW);
    expect(plan.running).toEqual([]);
    expect(plan.held.map((l) => l.id)).toEqual(['l1']);
    expect(ids(plan.toClaim)).toEqual(['2026-11-27-other-thing']);
  });

  it('released, failed and dismissed launches hold nothing', () => {
    for (const status of ['released', 'failed', 'dismissed'] as const) expect(holdsTask(launch({ status }), open, NOW)).toBe(false);
  });
});

describe('launchPrompt', () => {
  it('makes the session look for someone else on the task first, and name the task in its PR', () => {
    const p = launchPrompt(task());
    expect(p).toMatch(/открыт[а-я]* PR/);
    expect(p).toContain('2026-11-26-stale-doc-paths');
    expect(p).toMatch(/заголов/);
  });

  it('first attaches the repository when the session starts without one', () => {
    const p = launchPrompt(task());
    expect(p).toContain('add_repo');
    expect(p).toMatch(/owner\s*=\s*dkicekeeper.*repo\s*=\s*Dalada/);
  });

  it('works in a local session too, where the repository is the open folder', () => {
    expect(launchPrompt(task())).toMatch(/локальн/);
  });

  it('names the repository and the task, keeps to the standard, does not merge, ends with a status line', () => {
    const p = launchPrompt(task());
    expect(p).toContain('dkicekeeper/Dalada');
    expect(p).toContain('docs/backlog/2026-11-26-stale-doc-paths.md');
    expect(p).toContain('docs/project.md');
    expect(p).toMatch(/не мержи/i);
    expect(p).toContain('Статус:');
  });
});

describe('claudeLinks', () => {
  it('opens a new session of Claude Desktop with the prompt in its box, and the web as the way back', () => {
    const l = claudeLinks('Сделай задачу\nдва');
    expect(l.desktop).toBe(`claude://code/new?q=${encodeURIComponent('Сделай задачу\nдва')}`);
    expect(l.web).toBe('https://claude.ai/code');
  });

  it('a prompt over the link limit goes by the clipboard alone', () => {
    expect(claudeLinks('я'.repeat(5001)).desktop).toBe('claude://code/new');
  });
});

describe('managerAlerts', () => {
  it('a failed launch, or a claim that never started within the hour, is a note for a day', () => {
    const failed = launch({ status: 'failed', error: 'create_session: denied', claimedAt: minutesAgo(30) });
    const lost = launch({ id: 'l2', status: 'claimed', claimedAt: minutesAgo(90), startedAt: null, sessionId: null });
    const fresh = launch({ id: 'l3', status: 'claimed', claimedAt: minutesAgo(10), startedAt: null, sessionId: null });
    const old = launch({ id: 'l4', status: 'failed', error: 'x', claimedAt: minutesAgo(25 * 60) });
    const items = managerAlerts([failed, lost, fresh, old], NOW);
    expect(items.map((i) => i.key)).toEqual(['manager:failed:l1', 'manager:failed:l2']);
    expect(items[0]).toMatchObject({ kind: 'manager_failed', level: 'note', projectId: 'p-dalada', repo: 'dkicekeeper/Dalada' });
    expect(items[0]!.text).toContain('Устаревшие пути в документах');
    expect(items[0]!.text).toContain('create_session: denied');
    expect(items[1]!.text).toContain('сессия не запустилась за час');
  });
});

describe('managerView', () => {
  const cfg = { mode: 'propose' as const, limits: { daily: 2, concurrent: 2 } };

  it('shows every approved task, even past the first few', () => {
    const tasks = [
      task({ id: '2026-11-20-a', projectId: 'p1', repo: 'o/one' }),
      task({ id: '2026-11-21-b', projectId: 'p1', repo: 'o/one' }),
      task({ id: '2026-11-22-z', projectId: 'p2', repo: 'o/two', priority: 3 }),
    ];
    const approved = launch({ id: 'lz', repo: 'o/two', taskId: '2026-11-22-z', projectId: 'p2', status: 'approved', claimedAt: null, startedAt: null, sessionId: null });
    const plan = planLaunches(input({ tasks, launches: [approved] }), { mode: 'propose', dailyLimit: 2, concurrentLimit: 2 }, NOW);
    expect(managerView({ ...cfg, plan }).proposals.map((p) => [p.task.id, p.approved])).toEqual([
      ['2026-11-20-a', false],
      ['2026-11-21-b', false],
      ['2026-11-22-z', true],
    ]);
  });

  it('a launch that holds its task but no longer a slot can still be released', () => {
    const plan = planLaunches(input({ launches: [launch()], sessions: [{ id: 'session_abc', state: 'needs_owner', archived: false }] }), AUTO, NOW);
    const view = managerView({ ...cfg, plan });
    expect(view.running).toEqual([]);
    expect(view.held.map((l) => l.id)).toEqual(['l1']);
  });
});
