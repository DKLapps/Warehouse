import { describe, expect, it } from 'vitest';
import type { StoredItem } from '@/lib/domain/items';
import { buildBoardView } from '@/lib/domain/board';
import type { SourceHealth } from '@/lib/store/store';
import { NOW, minutesAgo, project, snapshot } from '../helpers/factories';

const item = (over: Partial<StoredItem> = {}): StoredItem => ({
  id: 'i1',
  key: 'k1',
  kind: 'release_rejected',
  level: 'request',
  projectId: 'p1',
  text: 'Apple отклонила 2.1',
  sessionId: null,
  pr: null,
  repo: 'o/r',
  since: minutesAgo(30),
  status: 'open',
  firstSeenAt: minutesAgo(30),
  snoozedUntil: null,
  dismissedText: null,
  notifiedAt: minutesAgo(29),
  notifiedText: null,
  telegramMessageId: null,
  resolvedAt: null,
  ...over,
});

const healthy: SourceHealth[] = [
  { source: 'github_webhook', lastOkAt: minutesAgo(3), lastErrorAt: null, note: null },
  { source: 'github_resync', lastOkAt: minutesAgo(10), lastErrorAt: null, note: null },
];

const view = (
  snap: Parameters<typeof snapshot>[0] = {},
  items: StoredItem[] = [],
  sources: SourceHealth[] = healthy,
) => buildBoardView(snapshot(snap), items, sources, NOW);

describe('attention block', () => {
  it('shows open items with project, age and a link to the PR', () => {
    const v = view({}, [item({ pr: { repo: 'o/r', number: 3 } })]);
    expect(v.attention).toEqual([
      {
        id: 'i1',
        level: 'request',
        kind: 'release_rejected',
        project: 'Tenra',
        text: 'Apple отклонила 2.1',
        ageMin: 30,
        fresh: false,
        prUrl: 'https://github.com/o/r/pull/3',
      },
    ]);
  });

  it('hides dismissed and snoozed items but counts the snoozed', () => {
    const v = view({}, [item({ id: 'a', status: 'dismissed' }), item({ id: 'b', status: 'snoozed' }), item({ id: 'c' })]);
    expect(v.attention.map((a) => a.id)).toEqual(['c']);
    expect(v.snoozed).toBe(1);
  });

  it('puts requests above notes, not-yet-notified first, then newest first', () => {
    const v = view({}, [
      item({ id: 'old', since: minutesAgo(900) }),
      item({ id: 'note-new', level: 'note', since: minutesAgo(1), notifiedAt: null }),
      item({ id: 'recent', since: minutesAgo(20) }),
      item({ id: 'fresh', since: minutesAgo(300), notifiedAt: null }),
      item({ id: 'note-old', level: 'note', since: minutesAgo(500) }),
    ]);
    expect(v.attention.map((a) => a.id)).toEqual(['fresh', 'recent', 'old', 'note-new', 'note-old']);
    expect(v.attention[0]?.fresh).toBe(true);
  });

  it('gives an item without a project the «Без проекта» label', () => {
    const [a] = view({}, [item({ projectId: null })]).attention;
    expect(a).toMatchObject({ prUrl: null, project: 'Без проекта' });
  });
});

describe('projects block', () => {
  it('lists projects with open items first, then by name, with the count', () => {
    const v = view({ projects: [project({ id: 'p1', name: 'Tenra' }), project({ id: 'p2', name: 'Dalada' }), project({ id: 'p3', name: 'Baja' })] }, [
      item({ id: 'a', projectId: 'p1' }),
      item({ id: 'b', projectId: 'p1', status: 'snoozed' }),
    ]);
    expect(v.projects).toEqual([
      { id: 'p1', name: 'Tenra', waiting: 1 },
      { id: 'p3', name: 'Baja', waiting: 0 },
      { id: 'p2', name: 'Dalada', waiting: 0 },
    ]);
  });
});

describe('source warnings', () => {
  it('is quiet when every source is healthy', () => {
    expect(view().warnings).toEqual([]);
  });

  it('warns when GitHub has not been resynced for three hours: the tick comes hourly', () => {
    const at = (minutes: number) => healthy.map((s) => (s.source === 'github_resync' ? { ...s, lastOkAt: minutesAgo(minutes) } : s));
    expect(view({}, [], at(150)).warnings).toEqual([]);
    expect(view({}, [], at(181)).warnings).toEqual(['GitHub не сверялся больше трёх часов — данные о PR могут быть устаревшими']);
  });

  it('warns when the last webhook result is an error, with its note', () => {
    const sources = healthy.map((s) =>
      s.source === 'github_webhook' ? { ...s, lastErrorAt: minutesAgo(1), note: '3 доставки не прошли' } : s,
    );
    expect(view({}, [], sources).warnings).toEqual(['Вебхуки GitHub: 3 доставки не прошли']);
  });

  it('warns when the Vercel cron, once seen, has not come for over a day', () => {
    const at = (minutes: number) => [...healthy, { source: 'vercel_cron' as const, lastOkAt: minutesAgo(minutes), lastErrorAt: null, note: null }];
    expect(view({}, [], at(23 * 60)).warnings).toEqual([]);
    expect(view({}, [], at(25 * 60)).warnings).toEqual(['Cron Vercel не приходил больше суток — утренняя сводка держится только на расписании GitHub']);
  });

  it('treats GitHub that never synced as late', () => {
    expect(view({}, [], []).warnings).toEqual(['GitHub не сверялся больше трёх часов — данные о PR могут быть устаревшими']);
  });

  it('says when the docs could not be read, until a read succeeds', () => {
    const failing = { source: 'docs_sync' as const, lastOkAt: minutesAgo(40), lastErrorAt: minutesAgo(5), note: 'o/r: GitHub 409' };
    expect(view({}, [], [...healthy, failing]).warnings).toEqual(['Документы проектов не прочитаны: o/r: GitHub 409']);
    expect(view({}, [], [...healthy, { ...failing, lastOkAt: NOW }]).warnings).toEqual([]);
  });
});

it('stamps the time', () => {
  expect(view().generatedAt).toBe(NOW.toISOString());
});
