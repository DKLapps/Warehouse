import { describe, expect, it } from 'vitest';
import type { TaskRow } from '@/lib/domain/backlog';
import { blockState, pickRuns, rulesCited, standardPrompt, standardReport, standardSummary, type RepoStandard } from '@/lib/domain/standard';

const good: RepoStandard = {
  checkedAt: '2026-12-08T10:00:00.000Z',
  workflow: 'current',
  lint: { state: 'success', url: 'https://github.com/o/a/actions/runs/1', at: '2026-12-08T09:00:00Z' },
  sync: { state: 'success', url: 'https://github.com/o/a/actions/runs/2', at: '2026-12-08T02:17:00Z' },
  block: 'present',
  claudeSha: 'c1',
  lastAudit: null,
};

const task = (over: Partial<TaskRow>): TaskRow => ({
  id: '2026-12-01-x',
  project: 'Tenra',
  projectId: 'p-tenra',
  repo: 'o/a',
  title: 'Задача',
  status: 'ready',
  type: 'chore',
  priority: 2,
  size: 's',
  needsOwner: null,
  plan: null,
  branch: null,
  pr: null,
  updated: null,
  body: '',
  url: 'https://github.com/o/a/blob/main/docs/backlog/2026-12-01-x.md',
  ...over,
});

const repo = (standard: RepoStandard | null, fullName = 'o/a') => ({ fullName, defaultBranch: 'main', standard });

describe('rulesCited', () => {
  it('finds the rule numbers a text names, once each', () => {
    expect(rulesCited('Нарушено (DOC-2) и REL-7, снова DOC-2; не правило: CI-x, ABC-3')).toEqual(['DOC-2', 'REL-7']);
  });
});

describe('blockState', () => {
  it('tells a file with the block from one without it and one with broken marks', () => {
    const start = '<!-- warehouse:standard:start -->';
    const end = '<!-- warehouse:standard:end -->';
    expect(blockState(`# P\n\n${start}\nправила\n${end}\n`)).toBe('present');
    expect(blockState('# P\n')).toBe('missing');
    expect(blockState(`# P\n${start}\n`)).toBe('broken');
    expect(blockState(`${end}\n${start}\n`)).toBe('broken');
  });
});

describe('pickRuns', () => {
  it('takes the newest finished push run for the lint and the newest scheduled or manual one for the block', () => {
    const runs = [
      { event: 'push', status: 'in_progress', conclusion: null, html_url: 'u0', created_at: '2026-12-08T10:00:00Z' },
      { event: 'push', status: 'completed', conclusion: 'failure', html_url: 'u1', created_at: '2026-12-08T09:00:00Z' },
      { event: 'schedule', status: 'completed', conclusion: 'success', html_url: 'u2', created_at: '2026-12-08T02:17:00Z' },
      { event: 'push', status: 'completed', conclusion: 'success', html_url: 'u3', created_at: '2026-12-07T09:00:00Z' },
    ];
    expect(pickRuns(runs)).toEqual({
      lint: { state: 'failure', url: 'u1', at: '2026-12-08T09:00:00Z' },
      sync: { state: 'success', url: 'u2', at: '2026-12-08T02:17:00Z' },
    });
    expect(pickRuns([])).toEqual({ lint: { state: 'none', url: null, at: null }, sync: { state: 'none', url: null, at: null } });
  });
});

describe('standardReport', () => {
  it('is in order when every check passes and no task records a departure', () => {
    const r = standardReport({ repos: [repo(good)], hasPassport: true, tasks: [task({ title: 'Обычная задача' })], standardRepo: 'o/warehouse' });
    expect(r.state).toBe('ok');
    expect(r.issues).toBe(0);
    expect(r.checks.every((c) => c.ok)).toBe(true);
  });

  it('names what fails, with how to fix it, and counts the departures audit tasks record', () => {
    const bad: RepoStandard = {
      ...good,
      workflow: 'outdated',
      lint: { state: 'failure', url: 'https://github.com/o/a/actions/runs/9', at: null },
      block: 'missing',
    };
    const r = standardReport({
      repos: [repo(bad)],
      hasPassport: false,
      tasks: [
        task({ id: 'a', title: 'Перенести планы в docs/plans', body: 'Заметки: правило DOC-2.' }),
        task({ id: 'b', title: 'Предложение', status: 'idea', body: 'AUD-3: предложение к DOC-5' }),
      ],
      standardRepo: 'o/warehouse',
    });
    expect(r.state).toBe('issues');
    const failed = r.checks.filter((c) => c.ok === false).map((c) => c.id);
    expect(failed).toEqual(['passport', 'workflow', 'lint', 'block']);
    expect(r.checks.find((c) => c.id === 'lint')!.url).toBe('https://github.com/o/a/actions/runs/9');
    expect(r.checks.find((c) => c.id === 'workflow')!.fix).toContain('standard/workflow.yml');
    // An idea is a proposal, not a departure.
    expect(r.deviations.map((d) => [d.id, d.rules])).toEqual([['a', ['DOC-2']]]);
    expect(r.issues).toBe(5);
  });

  it('does not ask the standard repository for a copy of its own workflow', () => {
    const own: RepoStandard = { ...good, workflow: 'outdated' };
    const r = standardReport({ repos: [repo(own, 'o/warehouse')], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' });
    expect(r.checks.find((c) => c.id === 'workflow')).toBeUndefined();
    expect(r.state).toBe('ok');
  });

  it('asks nothing of the second repository of a project that has neither the workflow nor a CLAUDE.md', () => {
    const assets: RepoStandard = { ...good, workflow: 'missing', block: 'missing', claudeSha: null, lint: { state: 'none', url: null, at: null }, sync: { state: 'none', url: null, at: null } };
    const r = standardReport({ repos: [repo(good), repo(assets, 'o/assets')], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' });
    expect(r.state).toBe('ok');
    expect(r.checks.some((c) => c.repo === 'o/assets')).toBe(false);
    // Alone, the same repository is a project that does not keep to the standard.
    expect(standardReport({ repos: [repo(assets)], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' }).state).toBe('issues');
  });

  it('says it does not know yet when nothing was checked', () => {
    const r = standardReport({ repos: [repo(null)], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' });
    expect(r.state).toBe('unknown');
    expect(r.checks.filter((c) => c.ok === null).length).toBeGreaterThan(0);
  });

  it('a missing workflow leaves the lint and the block unknown rather than failed twice', () => {
    const none: RepoStandard = { ...good, workflow: 'missing', lint: { state: 'none', url: null, at: null }, sync: { state: 'none', url: null, at: null } };
    const r = standardReport({ repos: [repo(none)], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' });
    expect(r.checks.filter((c) => c.ok === false).map((c) => c.id)).toEqual(['workflow']);
    expect(r.issues).toBe(1);
  });

  it('a block the scheduled run could not refresh is a failure with its run', () => {
    const stale: RepoStandard = { ...good, sync: { state: 'failure', url: 'https://github.com/o/a/actions/runs/5', at: null } };
    const r = standardReport({ repos: [repo(stale)], hasPassport: true, tasks: [], standardRepo: 'o/warehouse' });
    const block = r.checks.find((c) => c.id === 'block')!;
    expect(block.ok).toBe(false);
    expect(block.url).toBe('https://github.com/o/a/actions/runs/5');
  });
});

describe('standardPrompt', () => {
  it('asks a session to bring the project to the standard: what fails and which tasks record departures', () => {
    const bad: RepoStandard = { ...good, block: 'missing' };
    const tasks = [task({ id: '2026-12-01-plans', title: 'Перенести планы', body: 'DOC-2' })];
    const report = standardReport({ repos: [repo(bad)], hasPassport: true, tasks, standardRepo: 'o/warehouse' });
    const text = standardPrompt('Tenra', ['o/a'], report);
    expect(text).toContain('Tenra');
    expect(text).toContain('o/a');
    expect(text).toContain('Блок правил в CLAUDE.md');
    expect(text).toContain('2026-12-01-plans (DOC-2)');
    expect(text).toContain('lint.py');
    expect(text).toContain('шаги списком в конце сообщения');
    expect(text).not.toContain('Статус:');
  });
});

describe('standardSummary', () => {
  it('reports every project with repositories and the newest audit', () => {
    const projects = [{ id: 'p-a', name: 'A' }, { id: 'p-b', name: 'B' }, { id: 'p-empty', name: 'Пусто' }];
    const repos = [
      { fullName: 'o/a', projectId: 'p-a', defaultBranch: 'main' },
      { fullName: 'o/b', projectId: 'p-b', defaultBranch: 'main' },
    ];
    const states = [
      { repo: 'o/a', standard: { ...good, lastAudit: '2026-11-28' } },
      { repo: 'o/b', standard: null },
    ];
    const view = {
      generatedAt: '',
      ownerTasks: [],
      projects: [
        {
          id: 'p-a', name: 'A', repos: ['o/a'], counts: { open: 0, needsOwner: 0, inProgress: 0, ready: 0, ideas: 0 }, tasks: [], plans: [], decisions: [],
          passport: { title: 'A', stage: 'live', kind: null, platforms: [], links: {}, next: null, about: '' },
        },
      ],
    };
    const s = standardSummary(projects, repos, states, view, 'o/warehouse');
    expect(Object.keys(s.byProject)).toEqual(['p-a', 'p-b']);
    expect(s.byProject['p-a']!.state).toBe('ok');
    expect(s.byProject['p-b']!.state).toBe('issues'); // no passport
    expect(s.lastAudit).toBe('2026-11-28');
  });
});

describe('the rule numbers', () => {
  it('know every prefix the guidelines use', async () => {
    const { readFileSync } = await import('node:fs');
    const readme = readFileSync('standard/guides/README.md', 'utf8');
    const prefixes = [...readme.matchAll(/^\d+\. \[.+\]\(.+\) — ([A-Z]+)$/gm)].map((m) => m[1]!);
    expect(prefixes.length).toBeGreaterThan(5);
    for (const p of prefixes) expect(rulesCited(`${p}-1`)).toEqual([`${p}-1`]);
  });
});
