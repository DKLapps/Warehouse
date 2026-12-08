import { beforeEach, describe, expect, it } from 'vitest';
import { handleManagerAction, handleManagerClaim, handleManagerStarted } from '@/lib/api/manager';
import { handleBacklog, type OwnerDeps } from '@/lib/api/owner-api';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW, pr } from '../helpers/factories';

const TOKEN = 'report_token';
let store: PgStore;
let owner: boolean;

const REPO = 'dkicekeeper/Dalada';
const task = (id: string, over: Record<string, unknown> = {}) => ({
  repo: REPO,
  path: `docs/backlog/${id}.md`,
  kind: 'task' as const,
  id,
  title: `Задача ${id}`,
  status: 'ready',
  fields: { status: 'ready', priority: 2, size: 's', ...over },
  body: 'Зачем: …',
  blobSha: id,
});

beforeEach(async () => {
  ({ store } = await testStore());
  owner = true;
  await store.ensureRepo(REPO, 'main', 'Dalada');
  await store.replaceRepoDocs(REPO, [task('2026-11-26-stale-doc-paths'), task('2026-11-27-other', { priority: 3 })], 't1', NOW);
});

const bot = { store: undefined as unknown as PgStore, now: NOW, token: TOKEN };
const deps = () => ({ ...bot, store });
const ownerDeps = (): OwnerDeps => ({ store, now: NOW, isOwner: async () => owner, github: null });
const post = (path: string, body: unknown, auth: string | null = `Bearer ${TOKEN}`) =>
  new Request(`https://w.example${path}`, { method: 'POST', headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) });
const claim = async () => (await (await handleManagerClaim(post('/api/manager/claim', {}), deps())).json()) as { launches: { id: string; repo: string; sourceUrl: string; title: string; prompt: string; environmentName: string }[] };
const action = (body: unknown) => handleManagerAction(post('/api/manager/action', body, null), ownerDeps());

describe('POST /api/manager/claim', () => {
  it('needs the report token', async () => {
    expect((await handleManagerClaim(post('/api/manager/claim', {}, null), deps())).status).toBe(401);
    expect((await handleManagerClaim(post('/api/manager/claim', {}, 'Bearer nope'), deps())).status).toBe(401);
  });

  it('proposing: nothing until the owner approves, then that task, once', async () => {
    expect((await claim()).launches).toEqual([]);
    expect((await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(204);
    const { launches } = await claim();
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      repo: REPO,
      sourceUrl: 'https://github.com/dkicekeeper/Dalada',
      title: 'Задача 2026-11-26-stale-doc-paths',
      environmentName: 'Dalada',
    });
    expect(launches[0]!.prompt).toContain('docs/backlog/2026-11-26-stale-doc-paths.md');
    expect((await claim()).launches).toEqual([]);
  });

  it('on its own: takes the first candidate within the limits', async () => {
    await store.patchSettings({ managerMode: 'auto' });
    expect((await claim()).launches.map((l) => l.title)).toEqual(['Задача 2026-11-26-stale-doc-paths']);
  });

  it('off: nothing, even what was approved', async () => {
    await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' });
    await store.patchSettings({ managerMode: 'off' });
    expect((await claim()).launches).toEqual([]);
  });

  it('a task with an open PR of its word is not taken', async () => {
    await store.patchSettings({ managerMode: 'auto' });
    await store.upsertPr(pr({ repo: REPO, number: 9, branch: 'claude/stale-doc-paths-q1', title: 'Пути' }));
    expect((await claim()).launches.map((l) => l.title)).toEqual(['Задача 2026-11-27-other']);
  });
});

describe('POST /api/manager/started', () => {
  it('records the session of a claimed launch, or its error', async () => {
    await store.patchSettings({ managerMode: 'auto' });
    const [l] = (await claim()).launches;
    expect((await handleManagerStarted(post('/api/manager/started', { id: l!.id, sessionId: 'session_01AbC' }), deps())).status).toBe(204);
    expect((await store.listLaunches(NOW))[0]).toMatchObject({ status: 'started', sessionId: 'session_01AbC' });
    expect((await handleManagerStarted(post('/api/manager/started', { id: l!.id, error: 'x' }), deps())).status).toBe(404);
  });

  it('rejects a body that is neither, and needs the token', async () => {
    expect((await handleManagerStarted(post('/api/manager/started', { id: 'x' }), deps())).status).toBe(400);
    expect((await handleManagerStarted(post('/api/manager/started', { id: 'x', sessionId: 's' }, null), deps())).status).toBe(401);
  });
});

describe('POST /api/manager/action', () => {
  it('only the owner; a task twice is taken; an unknown task is refused', async () => {
    owner = false;
    expect((await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(401);
    owner = true;
    expect((await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(204);
    expect((await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(409);
    expect((await action({ action: 'approve', repo: REPO, taskId: '2026-01-01-nope' })).status).toBe(404);
  });

  it('put off and release', async () => {
    expect((await action({ action: 'dismiss', repo: REPO, taskId: '2026-11-27-other' })).status).toBe(204);
    await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' });
    const approved = (await store.listLaunches(NOW)).find((x) => x.status === 'approved')!;
    expect((await action({ action: 'release', id: approved.id })).status).toBe(204);
    expect((await action({ action: 'release', id: approved.id })).status).toBe(404);
  });
});

describe('the owner launches a task', () => {
  it('records it as started and gives the prompt; twice is taken; a taken or unknown task is refused', async () => {
    const res = await action({ action: 'launch', repo: REPO, taskId: '2026-11-26-stale-doc-paths' });
    expect(res.status).toBe(200);
    const { prompt } = (await res.json()) as { prompt: string };
    expect(prompt).toContain('docs/backlog/2026-11-26-stale-doc-paths.md');
    expect((await store.listLaunches(NOW))[0]).toMatchObject({ status: 'started', sessionId: null });
    expect((await action({ action: 'launch', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(409);
    expect((await action({ action: 'launch', repo: REPO, taskId: '2026-01-01-nope' })).status).toBe(404);
  });

  it('a task with an open PR of it is taken', async () => {
    await store.upsertPr(pr({ repo: REPO, number: 9, branch: 'claude/stale-doc-paths-q1', title: 'Пути' }));
    expect((await action({ action: 'launch', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(409);
  });

  it('only the owner', async () => {
    owner = false;
    expect((await action({ action: 'launch', repo: REPO, taskId: '2026-11-26-stale-doc-paths' })).status).toBe(401);
  });

  it('an executor does not take what the owner started', async () => {
    await action({ action: 'launch', repo: REPO, taskId: '2026-11-26-stale-doc-paths' });
    await store.patchSettings({ managerMode: 'auto' });
    expect((await claim()).launches.map((l) => l.title)).toEqual(['Задача 2026-11-27-other']);
  });
});

describe('the manager on /api/backlog', () => {
  it('shows the mode, the proposals and what was approved', async () => {
    await action({ action: 'approve', repo: REPO, taskId: '2026-11-26-stale-doc-paths' });
    const body = (await (await handleBacklog(ownerDeps())).json()) as {
      manager: { mode: string; limits: { daily: number; concurrent: number }; proposals: { task: { id: string }; approved: boolean }[]; running: unknown[] };
    };
    expect(body.manager).toMatchObject({ mode: 'propose', limits: { daily: 2, concurrent: 2 }, running: [] });
    expect(body.manager.proposals.map((p) => [p.task.id, p.approved])).toEqual([
      ['2026-11-26-stale-doc-paths', true],
      ['2026-11-27-other', false],
    ]);
  });
});
