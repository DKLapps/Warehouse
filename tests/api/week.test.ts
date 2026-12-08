import { beforeEach, describe, expect, it } from 'vitest';
import { handleWeek } from '@/lib/api/week';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, pr } from '../helpers/factories';

let store: PgStore;
beforeEach(async () => {
  ({ store } = await testStore());
});

describe('GET /api/week', () => {
  it('gives nothing without the owner’s sign-in', async () => {
    expect((await handleWeek({ store, now: NOW, isOwner: async () => false })).status).toBe(401);
  });

  it('reports the week: merged PRs and tasks closed by the archive, by project', async () => {
    await store.ensureRepo('o/r', 'main', 'R');
    await store.upsertPr(pr({ repo: 'o/r', number: 5, title: 'Done', state: 'merged', updatedAt: new Date(NOW.getTime() - 86_400_000) }));
    await store.upsertPr(pr({ repo: 'o/r', number: 6, title: 'Old', state: 'merged', updatedAt: new Date(NOW.getTime() - 9 * 86_400_000) }));
    await store.recordClosedTasks('o/r', [{ id: '2026-11-20-x', title: 'Задача', status: 'done', pr: 5 }], NOW);
    const res = await handleWeek({ store, now: NOW, isOwner: async () => true });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.totals).toEqual({ merged: 1, done: 1, dropped: 0 });
    expect(body.projects).toEqual([
      expect.objectContaining({ name: 'R', merged: [expect.objectContaining({ number: 5 })], closed: [expect.objectContaining({ id: '2026-11-20-x', pr: 5 })] }),
    ]);
  });
});
