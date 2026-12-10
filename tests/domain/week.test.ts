import { describe, expect, it } from 'vitest';
import type { TaskRow } from '@/lib/domain/backlog';
import type { StoredItem } from '@/lib/domain/items';
import type { ProductMetrics } from '@/lib/domain/metrics';
import type { StandardReport } from '@/lib/domain/standard';
import type { PullRequest } from '@/lib/domain/types';
import { DEFAULT_SETTINGS } from '@/lib/domain/types';
import { formatWeek, isWeeklyDue, weekMetricLines, weeklyReport, type WeekInput } from '@/lib/domain/week';

// A Friday, 19:00 in Almaty (UTC+5).
const NOW = new Date('2026-12-11T14:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

const projects = [
  { id: 'p-a', name: 'Alpha' },
  { id: 'p-b', name: 'Beta' },
];
const repos = [
  { fullName: 'o/a', projectId: 'p-a', defaultBranch: 'main' },
  { fullName: 'o/b', projectId: 'p-b', defaultBranch: 'main' },
];

const pr = (over: Partial<PullRequest>): PullRequest => ({
  repo: 'o/a', number: 1, title: 'Change', branch: 'claude/x', headSha: 's', state: 'merged', draft: false, mergeable: null,
  checks: 'success', openedAt: daysAgo(3), updatedAt: daysAgo(2), sessionId: null, ...over,
});

const item = (over: Partial<StoredItem>): StoredItem => ({
  id: 'i', key: 'k', kind: 'session_needs_owner', level: 'request', projectId: 'p-a', text: 'ответить сессии', sessionId: null, pr: null,
  repo: null, since: daysAgo(4), status: 'open', firstSeenAt: daysAgo(4), snoozedUntil: null, dismissedText: null, notifiedAt: null,
  notifiedText: null, telegramMessageId: null, resolvedAt: null, ...over,
});

const ownerTask = (over: Partial<TaskRow>): TaskRow => ({
  id: '2026-11-01-key', project: 'Beta', projectId: 'p-b', repo: 'o/b', title: 'Ключ API', status: 'blocked', type: 'chore', priority: 2,
  size: 's', needsOwner: 'добавить ключ', plan: null, branch: null, pr: null, updated: '2026-11-01', body: '',
  url: 'https://github.com/o/b/blob/main/docs/backlog/2026-11-01-key.md', ...over,
});

const report = (over: Partial<StandardReport>): StandardReport => ({ state: 'ok', checks: [], deviations: [], issues: 0, checkedAt: NOW.toISOString(), ...over });

const input = (over: Partial<WeekInput> = {}): WeekInput => ({
  projects,
  repos,
  merged: [pr({ number: 4, title: 'Paywall' }), pr({ repo: 'o/b', number: 9, title: 'Maps' }), pr({ number: 2, updatedAt: daysAgo(9) })],
  closed: [
    { repo: 'o/a', id: '2026-12-01-paywall', title: 'Пейволл', status: 'done', pr: 4, closedAt: daysAgo(2) },
    { repo: 'o/a', id: '2026-12-02-old', title: 'Старая', status: 'dropped', pr: null, closedAt: daysAgo(1) },
  ],
  items: [
    item({ id: 'r1', text: 'смержить PR', since: daysAgo(1) }),
    item({ id: 'r2', text: 'ответить сессии', since: daysAgo(6) }),
    item({ id: 's1', kind: 'task_stalled', level: 'note', text: 'задача в работе без движения: Карта', since: daysAgo(10), projectId: 'p-b' }),
    item({ id: 'x', status: 'snoozed', text: 'отложено', since: daysAgo(30) }),
  ],
  ownerTasks: [ownerTask({})],
  standard: { byProject: { 'p-a': report({}), 'p-b': report({ state: 'issues', issues: 2 }) }, lastAudit: '2026-11-20' },
  metrics: null,
  ...over,
});

describe('weeklyReport', () => {
  it('counts what got done this week by project: merged PRs and closed tasks', () => {
    const r = weeklyReport(input(), NOW);
    expect(r.from).toBe('2026-12-04');
    expect(r.to).toBe('2026-12-11');
    expect(r.totals).toEqual({ merged: 2, done: 1, dropped: 1 });
    const alpha = r.projects.find((p) => p.name === 'Alpha')!;
    expect(alpha.merged.map((m) => m.title)).toEqual(['Paywall']);
    expect(alpha.merged[0]!.url).toBe('https://github.com/o/a/pull/4');
    expect(alpha.closed.map((c) => [c.title, c.status])).toEqual([
      ['Пейволл', 'done'],
      ['Старая', 'dropped'],
    ]);
    expect(alpha.closed[0]!.url).toBe('https://github.com/o/a/blob/main/docs/archive/backlog/2026-12-01-paywall.md');
    expect(r.projects.map((p) => p.name)).toEqual(['Alpha', 'Beta']);
  });

  it('lists what stalled, and what waits for the owner longest, open items and owner tasks together', () => {
    const r = weeklyReport(input(), NOW);
    expect(r.stalled).toEqual([{ project: 'Beta', text: 'задача в работе без движения: Карта', days: 10 }]);
    expect(r.waiting.map((w) => [w.text, w.days])).toEqual([
      ['Ключ API: добавить ключ', 40],
      ['ответить сессии', 6],
      ['смержить PR', 1],
    ]);
  });

  it('sums up the standard: projects in order, those with issues, the last audit', () => {
    const r = weeklyReport(input(), NOW);
    expect(r.standard).toEqual({ ok: 1, issues: [{ project: 'Beta', issues: 2 }], lastAudit: '2026-11-20' });
  });
});

describe('weekMetricLines', () => {
  it('says each product’s week in installs, trials and revenue, with the change against the week before', () => {
    const kpi = <T,>(value: T | null, previous: T | null, change: number | 'new' | null) => ({ value, previous, change });
    const product = {
      projectId: 'p-a',
      name: 'Alpha',
      installs: kpi(120, 100, 0.2),
      trials: kpi(15, 15, 0),
      revenue: { ...kpi({ amount: 42.5, currency: 'USD' }, null, 'new'), net: true },
    } as unknown as ProductMetrics;
    const nothing = { ...product, name: 'Empty', installs: kpi(null, null, null), trials: kpi(null, null, null), revenue: { ...kpi(null, null, null), net: true } } as unknown as ProductMetrics;
    const [line, ...rest] = weekMetricLines([product, nothing]);
    expect(rest).toEqual([]);
    expect(line).toContain('Alpha');
    expect(line).toContain('120 установок (+20 %)');
    expect(line).toContain('15 пробных (0 %)');
    expect(line).toContain('выручка');
  });
});

describe('isWeeklyDue', () => {
  const cfg = { ...DEFAULT_SETTINGS, telegramChatId: '42' };
  it('is due on Friday evening in the owner’s time zone, once', () => {
    expect(isWeeklyDue(NOW, cfg)).toBe(true);
    expect(isWeeklyDue(NOW, { ...cfg, lastWeeklyAt: new Date(NOW.getTime() - 3_600_000) })).toBe(false);
    expect(isWeeklyDue(NOW, { ...cfg, lastWeeklyAt: daysAgo(7) })).toBe(true);
  });
  it('waits for the evening, skips other days and quiet hours, and needs a chat', () => {
    expect(isWeeklyDue(new Date('2026-12-11T10:00:00Z'), cfg)).toBe(false); // 15:00 Friday
    expect(isWeeklyDue(new Date('2026-12-10T14:00:00Z'), cfg)).toBe(false); // Thursday
    expect(isWeeklyDue(new Date('2026-12-11T18:30:00Z'), cfg)).toBe(false); // 23:30, quiet
    expect(isWeeklyDue(NOW, { ...cfg, telegramChatId: null })).toBe(false);
  });
});

describe('formatWeek', () => {
  it('is one Telegram message with the sections that have something, and a link to the page', () => {
    const text = formatWeek(weeklyReport(input(), NOW), 'https://w.example');
    expect(text).toContain('<b>Неделя 4–11 дек.</b>');
    expect(text).toContain('Смержено PR: 2');
    expect(text).toContain('Закрыто задач: 1');
    expect(text).toContain('Застряло');
    expect(text).toContain('Дольше всего ждёт вас');
    expect(text).toContain('Стандарт');
    expect(text).toContain('<a href="https://w.example/week">');
    expect(text).not.toContain('Цифры');
    expect(text).not.toContain('Выпуски');
  });

  it('names the releases of the week by project', () => {
    const r = weeklyReport(input({ releases: { 'p-b': ['вышла в App Store: B 1.2'], 'p-none': ['x'] } }), NOW);
    expect(r.releases).toEqual([{ project: projects.find((p) => p.id === 'p-b')!.name, lines: ['вышла в App Store: B 1.2'] }]);
    expect(formatWeek(r, 'https://w.example')).toContain('<b>Выпуски</b>');
  });

  it('stays within Telegram’s limit by dropping whole lines from the end', () => {
    const long = 'x'.repeat(300);
    const many = Array.from({ length: 12 }, (_, i) => item({ id: `w${i}`, text: `${long} ${i}`, since: daysAgo(i + 1) }));
    const stalled = many.map((i) => ({ ...i, kind: 'pr_stalled' as const, level: 'note' as const }));
    const r = weeklyReport(input({ items: [...many, ...stalled], metrics: [] }), NOW);
    r.metrics = Array.from({ length: 12 }, () => long);
    const text = formatWeek(r, 'https://w.example');
    expect(text.length).toBeLessThanOrEqual(3800);
    expect(text.endsWith('<a href="https://w.example/week">Открыть неделю</a>')).toBe(true);
    expect((text.match(/<b>/g) ?? []).length).toBe((text.match(/<\/b>/g) ?? []).length);
  });

  it('escapes what came from the repositories', () => {
    const r = weeklyReport(input({ merged: [pr({ title: 'a <b> & c' })] }), NOW);
    expect(formatWeek(r, 'https://w.example')).toContain('a &lt;b&gt; &amp; c');
  });
});
