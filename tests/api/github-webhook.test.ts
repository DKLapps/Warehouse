import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleGithubWebhook } from '@/lib/api/github-webhook';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';
import { pullRequestEvent, pushEvent } from '../fixtures/github';

const SECRET = 'whsec_test';
const REPO = 'dkicekeeper/Platina';

let store: PgStore;
beforeEach(async () => {
  ({ store } = await testStore());
});

const sign = (body: string, secret = SECRET) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

function request(payload: unknown, o: { event?: string; delivery?: string | null; signature?: string | null } = {}) {
  const body = JSON.stringify(payload);
  const headers = new Headers({ 'content-type': 'application/json', 'x-github-event': o.event ?? 'pull_request' });
  if (o.delivery !== null) headers.set('x-github-delivery', o.delivery ?? 'd-1');
  if (o.signature !== null) headers.set('x-hub-signature-256', o.signature ?? sign(body));
  return new Request('https://w.example/api/github/webhook', { method: 'POST', headers, body });
}

const handle = (req: Request, over: Partial<Parameters<typeof handleGithubWebhook>[1]> = {}) =>
  handleGithubWebhook(req, {
    store,
    now: NOW,
    secret: SECRET,
    ...over,
  });

describe('GitHub webhook', () => {
  it('applies a signed delivery and marks the source healthy', async () => {
    const res = await handle(request(pullRequestEvent('opened')));
    expect(res.status).toBe(200);
    expect(await store.getPr(REPO, 3)).toMatchObject({ state: 'open' });
    expect(await store.getSources()).toMatchObject([{ source: 'github_webhook', lastOkAt: NOW }]);
  });

  it.each(['workflow_run', 'workflow_job', 'check_run', 'ping'])('answers %s at once and never touches the database', async (event) => {
    const broken = Object.create(store) as PgStore;
    broken.recordEvent = async () => {
      throw new Error('the database was touched');
    };
    const res = await handle(request({ repository: { full_name: REPO } }, { event }), { store: broken });
    expect(res.status).toBe(200);
    expect(await store.getSources()).toEqual([]);
  });

  it.each([
    ['a branch other than the default one', pushEvent()],
    ['a tag', pushEvent({ ref: 'refs/tags/v1.2' })],
    ['a deleted branch', pushEvent({ ref: 'refs/heads/main', deleted: true })],
  ])('answers a push to %s at once and never touches the database', async (_name, payload) => {
    const broken = Object.create(store) as PgStore;
    broken.recordEvent = async () => {
      throw new Error('the database was touched');
    };
    let stored = 0;
    const res = await handle(request(payload, { event: 'push' }), { store: broken, onStored: () => stored++ });
    expect(res.status).toBe(200);
    expect(stored).toBe(0);
    expect(await store.getSources()).toEqual([]);
  });

  it('stores a push to the default branch and marks its docs for reading', async () => {
    await store.ensureRepo(REPO, 'main', 'Platina');
    await store.replaceRepoDocs(REPO, [], 'none', NOW);
    let stored = 0;
    const res = await handle(request(pushEvent({ ref: 'refs/heads/main' }), { event: 'push' }), { onStored: () => stored++ });
    expect(res.status).toBe(200);
    expect(stored).toBe(1);
    expect((await store.listDocsState()).find((r) => r.repo === REPO)?.dirty).toBe(true);
  });

  it('lets a push through to the store when the payload does not name the default branch', async () => {
    let stored = 0;
    const payload = pushEvent({ repository: { id: 1001, full_name: REPO, name: 'Platina' } });
    expect((await handle(request(payload, { event: 'push' }), { onStored: () => stored++ })).status).toBe(200);
    expect(stored).toBe(1);
  });

  it('offers the heartbeat only after a delivery that reached the database', async () => {
    let stored = 0;
    const onStored = () => stored++;
    await handle(request({ repository: { full_name: REPO } }, { event: 'workflow_job', delivery: 'd-a' }), { onStored });
    expect(stored).toBe(0);
    await handle(request(pullRequestEvent('opened'), { delivery: 'd-b' }), { onStored });
    expect(stored).toBe(1);
    // A repeated delivery is answered without applying it again, and without a second heartbeat.
    await handle(request(pullRequestEvent('opened'), { delivery: 'd-b' }), { onStored });
    expect(stored).toBe(1);
  });

  it('offers no heartbeat after a delivery that failed to store', async () => {
    const broken = Object.create(store) as PgStore;
    broken.upsertPr = async () => {
      throw new Error('db down');
    };
    let stored = 0;
    expect((await handle(request(pullRequestEvent('opened')), { store: broken, onStored: () => stored++ })).status).toBe(500);
    expect(stored).toBe(0);
  });

  it.each([
    ['a wrong signature', { signature: 'sha256=' + '0'.repeat(64) }],
    ['a signature made with another secret', { signature: sign(JSON.stringify(pullRequestEvent('opened')), 'other') }],
    ['no signature', { signature: null }],
    ['a malformed signature', { signature: 'nonsense' }],
  ])('rejects %s with an empty 401 and stores nothing', async (_name, o) => {
    const res = await handle(request(pullRequestEvent('opened'), o));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
    expect(await store.getPr(REPO, 3)).toBeNull();
    expect(await store.getSources()).toEqual([]);
  });

  it('rejects everything when no secret is configured', async () => {
    const res = await handle(request(pullRequestEvent('opened')), { secret: '' });
    expect(res.status).toBe(401);
    expect(await store.getPr(REPO, 3)).toBeNull();
  });

  it('answers 200 to a repeated delivery without applying it again', async () => {
    await handle(request(pullRequestEvent('opened')));
    const stored = await store.getPr(REPO, 3);
    await store.upsertPr({ ...stored!, title: 'changed since' });
    const res = await handle(request(pullRequestEvent('opened')));
    expect(res.status).toBe(200);
    expect((await store.getPr(REPO, 3))?.title).toBe('changed since');
  });

  it('rejects a delivery without an id or an event name', async () => {
    expect((await handle(request(pullRequestEvent('opened'), { delivery: null }))).status).toBe(400);
  });

  it('answers 400 to a body that is not JSON, after checking the signature', async () => {
    const body = 'not json';
    const req = new Request('https://w.example/api/github/webhook', {
      method: 'POST',
      headers: { 'x-github-event': 'push', 'x-github-delivery': 'd-9', 'x-hub-signature-256': sign(body) },
      body,
    });
    expect((await handle(req)).status).toBe(400);
  });

  it('a failure to store answers 500 and marks the source unhealthy', async () => {
    const broken = Object.create(store) as PgStore;
    broken.upsertPr = async () => {
      throw new Error('db down');
    };
    const res = await handle(request(pullRequestEvent('opened')), { store: broken });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('');
    expect((await store.getSources())[0]).toMatchObject({ source: 'github_webhook', lastOkAt: null, note: 'db down' });
  });

  it('a delivery whose apply failed is applied when GitHub retries it, not taken for a duplicate', async () => {
    const broken = Object.create(store) as PgStore;
    broken.upsertPr = async () => {
      throw new Error('db down');
    };
    expect((await handle(request(pullRequestEvent('opened')), { store: broken })).status).toBe(500);
    expect(await store.getPr(REPO, 3)).toBeNull();
    // GitHub redelivers with the same delivery id.
    expect((await handle(request(pullRequestEvent('opened')))).status).toBe(200);
    expect(await store.getPr(REPO, 3)).not.toBeNull();
  });
});
