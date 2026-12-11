import { beforeEach, describe, expect, it } from 'vitest';
import { handleFeedback, handleFeedbackAction, type FeedbackResponse } from '@/lib/api/feedback';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

let store: PgStore;
const owner = (isOwner = true) => ({ store, now: NOW, isOwner: async () => isOwner, configured: true });
const post = (body: unknown) => new Request('https://w.example/api/feedback/action', { method: 'POST', body: JSON.stringify(body) });

beforeEach(async () => {
  ({ store } = await testStore());
  await store.ensureRepo('o/tenra', 'main', 'Tenra');
  const projectId = (await store.getRepo('o/tenra'))!.projectId;
  await store.saveReviews(
    [{ id: 'r1', app: '1', projectId, rating: 1, title: 'Вылетает', body: 'При входе', nickname: null, territory: 'KAZ', createdAt: NOW, status: 'new' }],
    NOW,
  );
});

describe('GET /api/feedback', () => {
  it('gives nothing without the owner’s sign-in', async () => {
    expect((await handleFeedback(owner(false))).status).toBe(401);
  });

  it('gives the reviews, the projects with their repositories, and how the reading goes', async () => {
    await store.touchSource('appstore_reviews', NOW, false, 'HTTP 403');
    const body = (await (await handleFeedback(owner())).json()) as FeedbackResponse;
    expect(body.reviews).toEqual([expect.objectContaining({ id: 'r1', rating: 1, createdAt: NOW.toISOString() })]);
    expect(body.projects).toEqual([expect.objectContaining({ name: 'Tenra', repos: ['o/tenra'] })]);
    expect(body.source).toMatchObject({ configured: true, lastOkAt: null, note: 'HTTP 403' });
  });

  it('gives each app’s stars over all countries and per country', async () => {
    const projectId = (await store.getRepo('o/tenra'))!.projectId;
    await store.saveApps([{ id: '1', name: 'Tenra', bundleId: null, projectId }], NOW);
    await store.saveRatings([{ app: '1', country: 'kz', average: 5, count: 3 }, { app: '1', country: 'us', average: 4, count: 1 }], ['kz', 'us'], '2026-11-25', NOW);
    await store.touchSource('appstore_ratings', NOW, true);
    const body = (await (await handleFeedback(owner())).json()) as FeedbackResponse;
    expect(body.ratings).toEqual({
      apps: [{ app: '1', name: 'Tenra', projectId, average: 4.75, count: 4, countries: [{ country: 'kz', average: 5, count: 3 }, { country: 'us', average: 4, count: 1 }] }],
      readAt: NOW.toISOString(),
    });
  });
});

describe('POST /api/feedback/action', () => {
  it('marks a review, and refuses a stranger, a bad body and an unknown review', async () => {
    expect((await handleFeedbackAction(post({ id: 'r1', action: 'read' }), owner(false))).status).toBe(401);
    expect((await handleFeedbackAction(post({ id: 'r1', action: 'delete' }), owner())).status).toBe(400);
    expect((await handleFeedbackAction(post({ id: 'nope', action: 'read' }), owner())).status).toBe(404);
    expect((await handleFeedbackAction(post({ id: 'r1', action: 'task' }), owner())).status).toBe(204);
    expect((await store.listReviews())[0]?.status).toBe('task');
  });
});
