import { beforeEach, describe, expect, it } from 'vitest';
import {
  handleBacklog,
  handleBoard,
  handleItemAction,
  handleSettingsGet,
  handleSettingsPost,
  nextMorning,
  type OwnerDeps,
} from '@/lib/api/owner-api';
import type { DesiredItem } from '@/lib/domain/attention';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, minutesAgo, minutesFromNow } from '../helpers/factories';

let store: PgStore;
let owner: boolean;
beforeEach(async () => {
  ({ store } = await testStore());
  owner = true;
});

const deps = (over: Partial<OwnerDeps> = {}): OwnerDeps => ({
  store,
  now: NOW,
  isOwner: async () => owner,
  github: {
    resync: async () => ({ drift: 0 }),
    failedDeliveriesSince: async () => 0,
    flushedSince: async () => true,
    bufferedSince: async () => [],
    syncDocs: async () => ({ read: 0, changed: 0 }),
    listFiles: async () => [],
    createFile: async () => '',
  },
  ...over,
});

const post = (body: unknown) => new Request('https://w.example/api/x', { method: 'POST', body: JSON.stringify(body) });

const desired = (over: Partial<DesiredItem> = {}): DesiredItem => ({
  key: 'release:x',
  kind: 'release_rejected',
  level: 'request',
  projectId: null,
  text: 'Apple отклонила 1.0',
  sessionId: null,
  pr: null,
  repo: null,
  since: minutesAgo(10),
  ...over,
});

async function oneItem(): Promise<string> {
  await store.applyItemChanges({ insert: [desired()], update: [] }, NOW);
  return (await store.loadItems())[0]?.id as string;
}

describe('every owner endpoint refuses anyone else with an empty 401', () => {
  it.each([
    ['board', () => handleBoard(deps())],
    ['backlog', () => handleBacklog(deps())],
    ['item action', () => handleItemAction(post({ action: 'dismiss' }), 'x', deps())],
    ['settings read', () => handleSettingsGet(deps())],
    ['settings write', () => handleSettingsPost(post({ action: 'update', settings: {} }), deps())],
  ])('%s', async (_n, call) => {
    owner = false;
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
  });

  it('changes nothing for anyone else', async () => {
    const id = await oneItem();
    owner = false;
    await handleItemAction(post({ action: 'dismiss' }), id, deps());
    await handleSettingsPost(post({ action: 'update', settings: { quietStart: '01:00' } }), deps());
    expect((await store.getItem(id))?.status).toBe('open');
    expect((await store.getSettings()).quietStart).toBe('23:00');
  });
});

describe('GET /api/board', () => {
  it('returns the items and the projects, nothing about sessions or builds', async () => {
    await store.ensureRepo('o/r', 'main', 'Tenra');
    await oneItem();
    const res = await handleBoard(deps());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const board = await res.json();
    expect(board.generatedAt).toBe(NOW.toISOString());
    expect(board.attention).toMatchObject([{ text: 'Apple отклонила 1.0', project: 'Без проекта' }]);
    expect(board.projects).toMatchObject([{ name: 'Tenra', waiting: 0 }]);
    expect(board).not.toHaveProperty('queue');
    expect(board).not.toHaveProperty('macBuilds');
  });
});

describe('POST /api/items/:id', () => {
  it('dismiss remembers the dismissed text', async () => {
    const id = await oneItem();
    const res = await handleItemAction(post({ action: 'dismiss' }), id, deps());
    expect(res.status).toBe(204);
    expect(await store.getItem(id)).toMatchObject({ status: 'dismissed', dismissedText: 'Apple отклонила 1.0' });
  });

  it('snooze until tomorrow wakes at 08:00 Almaty the next day', async () => {
    const id = await oneItem();
    await handleItemAction(post({ action: 'snooze', until: 'tomorrow' }), id, deps());
    // NOW is 12:00 on 25 Nov in Almaty (UTC+5) → 08:00 on 26 Nov = 03:00 UTC.
    expect(await store.getItem(id)).toMatchObject({ status: 'snoozed', snoozedUntil: new Date('2026-11-26T03:00:00Z') });
  });

  it('snooze for a week wakes seven days later', async () => {
    const id = await oneItem();
    await handleItemAction(post({ action: 'snooze', until: 'week' }), id, deps());
    expect((await store.getItem(id))?.snoozedUntil).toEqual(minutesFromNow(7 * 1440));
  });

  it.each([
    ['an unknown action', { action: 'delete' }],
    ['snooze without a term', { action: 'snooze' }],
    ['snooze until an arbitrary date', { action: 'snooze', until: '2030-01-01' }],
    ['no body', null],
  ])('%s → 400, item untouched', async (_n, body) => {
    const id = await oneItem();
    expect((await handleItemAction(post(body), id, deps())).status).toBe(400);
    expect((await store.getItem(id))?.status).toBe('open');
  });

  it('an unknown or already resolved item → 404', async () => {
    expect((await handleItemAction(post({ action: 'dismiss' }), 'nope', deps())).status).toBe(404);
    const id = await oneItem();
    await store.patchItem(id, { status: 'resolved', resolvedAt: NOW });
    expect((await handleItemAction(post({ action: 'dismiss' }), id, deps())).status).toBe(404);
  });
});

describe('nextMorning', () => {
  it('before 08:00 local it is still the next calendar morning, never today', () => {
    // 03:00 Almaty on 26 Nov → 08:00 on 27 Nov
    expect(nextMorning(new Date('2026-11-25T22:00:00Z'), 'Asia/Almaty')).toEqual(new Date('2026-11-27T03:00:00Z'));
  });
  it('follows the time zone', () => {
    expect(nextMorning(new Date('2026-11-25T12:00:00Z'), 'UTC')).toEqual(new Date('2026-11-26T08:00:00Z'));
  });
});

describe('settings', () => {
  it('read returns settings, projects with their repositories and source health, never a secret', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    await store.touchSource('github_resync', minutesAgo(30), true);
    await store.patchSettings({ telegramChatId: '4242' });
    const body = await (await handleSettingsGet(deps())).json();
    expect(body).toEqual({
      settings: {
        quietStart: '23:00',
        quietEnd: '08:00',
        timezone: 'Asia/Almaty',
      },
      telegram: { bound: true, linkCode: null },
      projects: [{ id: tenra.projectId, name: 'Tenra', repos: ['o/Tenra'] }],
      sources: [{ source: 'github_resync', lastOkAt: minutesAgo(30).toISOString(), lastErrorAt: null, note: null }],
      metrics: { trialCostLimit: 15, inDigest: true, revenuecatProjects: [] },
    });
  });

  it('update changes only what is valid', async () => {
    const res = await handleSettingsPost(post({ action: 'update', settings: { quietStart: '22:30', quietEnd: '07:00' } }), deps());
    expect(res.status).toBe(204);
    expect(await store.getSettings()).toMatchObject({ quietStart: '22:30', quietEnd: '07:00' });
  });

  it.each([
    ['a time that is not HH:MM', { quietStart: '25:00' }],
    ['a time without leading zero', { quietEnd: '8:00' }],
    ['a field the owner may not set', { telegramChatId: '1' }],
    ['a setting that is gone', { workingTtlMin: 90 }],
    ['a manager setting', { managerMode: 'off' }],
  ])('update rejects %s with 400', async (_n, settings) => {
    expect((await handleSettingsPost(post({ action: 'update', settings }), deps())).status).toBe(400);
    expect(await store.getSettings()).toMatchObject({ quietStart: '23:00', telegramChatId: null });
  });

  it('metrics: the trial limit and the digest switch are the owner’s to set, within reason', async () => {
    expect((await handleSettingsPost(post({ action: 'update', settings: { metricsTrialCostLimit: 12.5, metricsInDigest: false } }), deps())).status).toBe(204);
    expect(await store.getSettings()).toMatchObject({ metricsTrialCostLimit: 12.5, metricsInDigest: false });
    expect((await handleSettingsPost(post({ action: 'update', settings: { metricsTrialCostLimit: 0 } }), deps())).status).toBe(400);
    expect((await handleSettingsPost(post({ action: 'update', settings: { metricsTrialCostLimit: 100_001 } }), deps())).status).toBe(400);
  });

  it('a RevenueCat project is tied to a Warehouse project, or back to the one of its name', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    await store.patchSettings({ revenuecatProjects: { p1: { name: 'Tenra app', projectId: null } } });
    expect((await handleSettingsPost(post({ action: 'linkRevenueCat', revenuecatId: 'p1', projectId: tenra.projectId }), deps())).status).toBe(204);
    const body = await (await handleSettingsGet(deps())).json();
    expect(body.metrics.revenuecatProjects).toEqual([{ id: 'p1', name: 'Tenra app', projectId: tenra.projectId }]);
    expect((await handleSettingsPost(post({ action: 'linkRevenueCat', revenuecatId: 'p1', projectId: null }), deps())).status).toBe(204);
    expect((await store.getSettings()).revenuecatProjects.p1?.projectId).toBeNull();
    expect((await handleSettingsPost(post({ action: 'linkRevenueCat', revenuecatId: 'nope', projectId: null }), deps())).status).toBe(400);
    expect((await handleSettingsPost(post({ action: 'linkRevenueCat', revenuecatId: 'p1', projectId: 'ghost' }), deps())).status).toBe(400);
  });

  it('linkTelegram issues a one-time code good for 15 minutes', async () => {
    const res = await handleSettingsPost(post({ action: 'linkTelegram' }), deps());
    const { code, expiresAt } = await res.json();
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(expiresAt).toBe(minutesFromNow(15).toISOString());
    expect((await store.getSettings()).telegramLinkCode).toEqual({ code, expiresAt: minutesFromNow(15) });
  });

  it('unlinkTelegram forgets the chat', async () => {
    await store.patchSettings({ telegramChatId: '4242' });
    await handleSettingsPost(post({ action: 'unlinkTelegram' }), deps());
    expect((await store.getSettings()).telegramChatId).toBeNull();
  });

  it('renameProject and moveRepo arrange the projects', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    await store.ensureRepo('o/tenra-assets', 'main', 'tenra-assets');
    for (const body of [
      { action: 'renameProject', projectId: tenra.projectId, name: '  Tenra iOS  ' },
      { action: 'moveRepo', repo: 'o/tenra-assets', projectId: tenra.projectId },
    ]) {
      expect((await handleSettingsPost(post(body), deps())).status).toBe(204);
    }
    const snap = await store.loadSnapshot();
    expect(snap.projects).toEqual([{ id: tenra.projectId, name: 'Tenra iOS' }]);
  });

  it('rejects an empty project name, an unknown project, and an unknown action', async () => {
    const tenra = await store.ensureRepo('o/Tenra', 'main', 'Tenra');
    expect((await handleSettingsPost(post({ action: 'renameProject', projectId: tenra.projectId, name: '   ' }), deps())).status).toBe(400);
    expect((await handleSettingsPost(post({ action: 'moveRepo', repo: 'o/Tenra', projectId: 'ghost' }), deps())).status).toBe(400);
    expect((await handleSettingsPost(post({ action: 'assignSession', sessionId: 's', projectId: tenra.projectId }), deps())).status).toBe(400);
    expect((await handleSettingsPost(post({ action: 'dropDatabase' }), deps())).status).toBe(400);
  });
});

describe('backlog', () => {
  const task = {
    repo: 'dkicekeeper/Platina', path: 'docs/backlog/2026-11-26-device-check.md', kind: 'task' as const, id: '2026-11-26-device-check',
    title: 'Проверка на устройстве', status: 'blocked', fields: { status: 'blocked', priority: 1, 'needs-owner': 'проверить на iPhone' },
    body: 'Зачем: видно только на телефоне.', blobSha: 'a',
  };

  it('returns the records of the projects and when they were last read', async () => {
    await store.ensureRepo('dkicekeeper/Platina', 'main', 'Platina');
    await store.replaceRepoDocs('dkicekeeper/Platina', [task], 't1', minutesAgo(3));
    const res = await handleBacklog(deps());
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.projects).toHaveLength(1);
    expect(view.projects[0]).toMatchObject({ name: 'Platina', counts: { open: 1, needsOwner: 1 } });
    expect(view.ownerTasks[0]).toMatchObject({ title: 'Проверка на устройстве', needsOwner: 'проверить на iPhone' });
    expect(view.syncedAt).toBe(minutesAgo(3).toISOString());
  });

  it('puts the owner tasks and the counts of each project on the board', async () => {
    const repo = await store.ensureRepo('dkicekeeper/Platina', 'main', 'Platina');
    await store.replaceRepoDocs('dkicekeeper/Platina', [task], 't1', NOW);
    const board = await (await handleBoard(deps())).json();
    expect(board.backlog.ownerTasks).toHaveLength(1);
    expect(board.backlog.byProject[repo.projectId]).toMatchObject({ open: 1, needsOwner: 1, stage: null });
  });

  it('says on the board how each project keeps to the standard', async () => {
    const repo = await store.ensureRepo('dkicekeeper/Platina', 'main', 'Platina');
    const audit = { ...task, id: '2026-12-01-plans', path: 'docs/backlog/2026-12-01-plans.md', title: 'Перенести планы', body: 'Заметки: DOC-2.' };
    await store.replaceRepoDocs('dkicekeeper/Platina', [audit], 't1', NOW);
    await store.saveRepoStandard('dkicekeeper/Platina', {
      checkedAt: NOW.toISOString(), workflow: 'current', lint: { state: 'success', url: null, at: null }, sync: { state: 'success', url: null, at: null },
      block: 'present', claudeSha: 'c', lastAudit: null,
    });
    const board = await (await handleBoard(deps())).json();
    const report = board.standard.byProject[repo.projectId];
    expect(report.state).toBe('issues');
    // The board reads the docs without their text, but the rule numbers they cite stay.
    expect(report.deviations).toEqual([expect.objectContaining({ id: '2026-12-01-plans', rules: ['DOC-2'] })]);
    expect(report.checks.find((c: { id: string }) => c.id === 'passport').ok).toBe(false);
  });

  it('is empty before anything was read', async () => {
    const view = await (await handleBacklog(deps())).json();
    expect(view).toMatchObject({ projects: [], ownerTasks: [], syncedAt: null });
  });
});

describe('before the migration has run', () => {
  const noTable = () => Promise.reject(new Error('relation "project_docs" does not exist'));

  it('the board still answers, without backlog data', async () => {
    const broken = Object.assign(Object.create(store), { listDocs: noTable }) as PgStore;
    const res = await handleBoard(deps({ store: broken }));
    expect(res.status).toBe(200);
    expect((await res.json()).backlog).toEqual({ ownerTasks: [], byProject: {} });
  });

  it('the backlog answers empty', async () => {
    const broken = Object.assign(Object.create(store), { listDocs: noTable, listDocsState: noTable }) as PgStore;
    const res = await handleBacklog(deps({ store: broken }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ projects: [], syncedAt: null });
  });
});
