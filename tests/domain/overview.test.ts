import { describe, expect, it } from 'vitest';
import type { TaskRow } from '@/lib/domain/backlog';
import type { StandardReport } from '@/lib/domain/standard';
import { buildInbox, kpis, projectCards, projectProducts, type BoardResponse } from '@/lib/domain/overview';
import { BOARD } from '../e2e/fixture';

const NOW = new Date('2026-11-26T12:00:00Z');

const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: '2026-11-20-store',
  project: 'Dalada',
  projectId: 'p-dalada',
  repo: 'dkicekeeper/Dalada',
  title: 'Скриншоты для App Store',
  status: 'blocked',
  type: 'content',
  priority: 1,
  size: 's',
  needsOwner: 'снять экран карты на телефоне',
  plan: null,
  branch: null,
  pr: null,
  updated: '2026-11-25',
  body: '',
  url: 'https://github.com/dkicekeeper/Dalada/blob/main/docs/backlog/2026-11-20-store.md',
  ...over,
});

const report = (state: StandardReport['state'], issues = 0) => ({ state, issues, checks: [], deviations: [], checkedAt: NOW.toISOString() }) as StandardReport;

const board: BoardResponse = {
  ...BOARD,
  backlog: {
    ownerTasks: [task()],
    byProject: {
      'p-dalada': { stage: 'live', open: 12, needsOwner: 1, inProgress: 2, ready: 3, ideas: 5 },
      'p-tenra': { stage: 'live', open: 4, needsOwner: 0, inProgress: 1, ready: 1, ideas: 2 },
    },
  },
  standard: { byProject: { 'p-dalada': report('issues', 2), 'p-tenra': report('ok'), 'p-platina': report('unknown') }, lastAudit: null },
};

describe('the inbox', () => {
  it('puts requests first, then the owner’s tasks, then the notes', () => {
    const rows = buildInbox(board, NOW);
    expect(rows.map((r) => r.level)).toEqual(['request', 'request', 'task', 'note', 'note']);
  });

  it('files releases and reviews apart from tasks and the standard', () => {
    const rows = buildInbox(board, NOW);
    expect(rows.map((r) => [r.key, r.tab])).toEqual([
      ['item:i1', 'product'],
      ['item:i2', 'product'],
      ['task:dkicekeeper/Dalada/2026-11-20-store', 'tasks'],
      ['item:i3', 'product'],
      ['item:i4', 'tasks'],
    ]);
  });

  it('says what a task needs from the owner and how old it is', () => {
    const row = buildInbox(board, NOW).find((r) => r.level === 'task');
    // A task knows only the day it was updated: its age is in whole days, not minutes.
    expect(row).toMatchObject({ project: 'Dalada', sub: 'Нужно от вас: снять экран карты на телефоне', kind: 'задача', ageMin: null, ageDays: 1 });
  });

  it('a task updated today is zero days old, and one without a readable date has no age', () => {
    const today = buildInbox({ ...board, backlog: { ownerTasks: [task({ updated: '2026-11-26' })], byProject: {} } }, NOW);
    expect(today.find((r) => r.level === 'task')?.ageDays).toBe(0);
    const rows = buildInbox({ ...board, backlog: { ownerTasks: [task({ updated: 'вчера' })], byProject: {} } }, NOW);
    expect(rows.find((r) => r.level === 'task')?.ageDays).toBeNull();
  });

  it('a service item carries minutes, not days, and its kind in words', () => {
    expect(buildInbox(board, NOW)[0]).toMatchObject({ ageMin: 540, ageDays: null, kind: 'отклонено Apple' });
  });

  it('works without the backlog part', () => {
    expect(buildInbox({ ...board, backlog: undefined }, NOW)).toHaveLength(4);
  });
});

describe('the numbers at the top', () => {
  it('count what needs the owner, what is open and who keeps to the standard', () => {
    expect(kpis(board)).toEqual({
      requests: 2,
      ownerTasks: 1,
      openTasks: 16,
      inProgress: 3,
      ready: 4,
      standardChecked: 2,
      standardOk: 1,
    });
  });
});

describe('project cards', () => {
  it('carry the stage, the task bar, the standard and the apps of each project', () => {
    const cards = projectCards(board);
    expect(cards.map((c) => c.name)).toEqual(['Platina', 'Tenra', 'Dalada']);
    expect(cards[0]).toMatchObject({ requests: 1, segments: null, standard: { state: 'unknown', issues: 0 } });
    expect(cards[0]!.releases).toHaveLength(1);
    expect(cards[1]).toMatchObject({ requests: 1, standard: { state: 'ok', issues: 0 }, releases: [] });
    expect(cards[2]).toMatchObject({
      stage: 'live',
      openTasks: 12,
      segments: { needsOwner: 1, inProgress: 2, ready: 3, ideas: 5, other: 1 },
      standard: { state: 'issues', issues: 2 },
    });
  });
});

describe('a project card\'s product line', () => {
  const kpi = (value: number | null, previous: number | null = null) => ({ value, previous, change: null });
  const money = (amount: number) => ({ value: { amount, currency: 'USD' }, previous: null, change: null });
  const product = (projectId: string | null, over: Record<string, unknown> = {}) =>
    ({ projectId, name: 'x', sources: ['appstore_sales'], installs: kpi(120, 100), revenue: { ...money(40), net: true }, adSpend: money(59.5), ...over }) as never;

  it('installs, revenue and ad spend of the week, the rating over every country and the new reviews', () => {
    const got = projectProducts(
      [product('p-tenra'), product(null)],
      [
        { app: '1', name: 'Tenra', projectId: 'p-tenra', average: 5, count: 3, countries: [] },
        { app: '2', name: 'Tenra Pro', projectId: 'p-tenra', average: 4, count: 1, countries: [] },
        { app: '3', name: 'Dalada', projectId: 'p-dalada', average: null, count: 0, countries: [] },
      ],
      [
        { projectId: 'p-tenra', status: 'new' },
        { projectId: 'p-tenra', status: 'read' },
        { projectId: 'p-dalada', status: 'new' },
      ],
    );
    expect(got['p-tenra']).toEqual({
      installs: { value: 120, previous: 100, change: null },
      revenue: { amount: 40, currency: 'USD' },
      adSpend: { amount: 59.5, currency: 'USD' },
      rating: { average: 4.75, count: 4 },
      newReviews: 1,
    });
    expect(got['p-dalada']).toEqual({ installs: null, revenue: null, adSpend: null, rating: null, newReviews: 1 });
  });

  it('without the numbers the cards still get their reviews', () => {
    expect(projectProducts(null, [], [{ projectId: 'p-tenra', status: 'new' }])['p-tenra']).toMatchObject({ installs: null, newReviews: 1 });
  });
});
