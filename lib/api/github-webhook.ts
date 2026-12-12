import { createHmac, timingSafeEqual } from 'node:crypto';
import type { GithubApp } from '@/lib/github/app';
import { BUFFERED, FLUSHED, FLUSH_EVERY_MIN } from '@/lib/github/buffer';
import { applyGithubEvent } from '@/lib/ingest/github';
import type { Store } from '@/lib/store/store';

const MINUTE = 60_000;

export interface GithubWebhookDeps {
  store: Store;
  now: Date;
  secret: string;
  /**
   * The app, to read its own delivery log. Present, a delivery the service wants waits in that log
   * (answered 202) unless no drain ran within the hour; absent, every one is written at once.
   */
  github?: Pick<GithubApp, 'flushedSince'> | null;
  /**
   * Called once a delivery has reached the database. The heartbeat rides on this, not on every 200:
   * the deliveries the service ignores (CI runs above all, a hundred an hour) and the buffered ones
   * must not wake Neon. The heartbeat also drains the buffer.
   */
  onStored?: () => void;
}

/**
 * The events the service reads: the repositories it is installed on, their names, pull requests
 * (what was merged, for releases and the week) and pushes to the default branch (they mark the docs
 * for reading). Anything else, pushes to other branches included, is answered at once and never
 * touches the database.
 */
const WANTED = new Set(['installation', 'installation_repositories', 'repository', 'pull_request', 'push']);

const empty = (status: number) => new Response(null, { status });

/**
 * A push the service has nothing to do with: a tag, a deleted branch, or a branch other than the
 * repository's default one. Read from the payload alone, so answering it costs no database wake.
 * A payload without its default branch is let through: the store decides as before.
 */
function idlePush(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as { ref?: unknown; deleted?: unknown; repository?: { default_branch?: unknown } | null };
  if (typeof p.ref !== 'string') return false;
  if (p.deleted === true || !p.ref.startsWith('refs/heads/')) return true;
  const main = p.repository?.default_branch;
  return typeof main === 'string' && p.ref !== `refs/heads/${main}`;
}

function signatureMatches(body: string, header: string | null, secret: string): boolean {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'), 'utf8');
  const given = Buffer.from(header.slice('sha256='.length), 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Writes one delivery and applies it. A delivery already written is left alone. One that fails is
 * forgotten again, so a redelivery (by hand, by the resync, or the next drain) is applied rather
 * than dropped as already seen; the failure marks the source and is thrown on.
 */
async function storeDelivery(store: Store, event: string, delivery: string, payload: unknown, now: Date): Promise<'new' | 'duplicate'> {
  let recorded = false;
  try {
    if ((await store.recordEvent('github_webhook', delivery, payload, now)) === 'duplicate') return 'duplicate';
    recorded = true;
    await applyGithubEvent(store, event, payload);
    await store.touchSource('github_webhook', now, true);
    return 'new';
  } catch (err) {
    if (recorded) await store.forgetEvent('github_webhook', delivery).catch(() => {});
    await store
      .touchSource('github_webhook', now, false, err instanceof Error ? err.message : 'ошибка обработки')
      .catch(() => {});
    throw err;
  }
}

/** Whether no drain ran within the hour, so this delivery should wake the database. */
async function flushDue(github: Pick<GithubApp, 'flushedSince'>, now: Date): Promise<boolean> {
  try {
    return !(await github.flushedSince(new Date(now.getTime() - FLUSH_EVERY_MIN * MINUTE)));
  } catch {
    // Not knowing, write it: a wake too many costs cents, a delivery that waits for hours does not.
    return true;
  }
}

export async function handleGithubWebhook(req: Request, deps: GithubWebhookDeps): Promise<Response> {
  const body = await req.text();
  if (!signatureMatches(body, req.headers.get('x-hub-signature-256'), deps.secret)) return empty(401);

  const event = req.headers.get('x-github-event');
  const delivery = req.headers.get('x-github-delivery');
  if (!event || !delivery) return empty(400);
  if (!WANTED.has(event)) return empty(200);

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return empty(400);
  }
  if (event === 'push' && idlePush(payload)) return empty(200);

  // GitHub keeps this delivery in its log; the next drain writes it.
  if (deps.github && !(await flushDue(deps.github, deps.now))) return empty(BUFFERED);

  try {
    if ((await storeDelivery(deps.store, event, delivery, payload, deps.now)) === 'duplicate') return empty(200);
  } catch {
    return empty(500);
  }
  deps.onStored?.();
  return empty(deps.github ? FLUSHED : 200);
}

const DRAIN_MARGIN_MIN = 10;

/**
 * Writes the deliveries waiting in GitHub's log: from a little before the last drain (a delivery
 * logged while that one read is not lost), or the last hour the first time. Returns how many it
 * wrote. A delivery that fails stays in the log for the next drain, which then starts from the
 * same place.
 */
export async function drainBuffered(deps: { store: Store; github: Pick<GithubApp, 'bufferedSince'>; now: Date }): Promise<number> {
  const { store, github, now } = deps;
  const last = (await store.getSources()).find((s) => s.source === 'github_drain')?.lastOkAt;
  const since = last ? new Date(last.getTime() - DRAIN_MARGIN_MIN * MINUTE) : new Date(now.getTime() - FLUSH_EVERY_MIN * MINUTE);
  let written = 0;
  for (const d of await github.bufferedSince(since)) {
    if ((await storeDelivery(store, d.event, d.guid, d.payload, now)) === 'new') written++;
  }
  await store.touchSource('github_drain', now, true);
  return written;
}
