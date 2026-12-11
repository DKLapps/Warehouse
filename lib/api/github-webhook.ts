import { createHmac, timingSafeEqual } from 'node:crypto';
import { applyGithubEvent } from '@/lib/ingest/github';
import type { Store } from '@/lib/store/store';

export interface GithubWebhookDeps {
  store: Store;
  now: Date;
  secret: string;
  /**
   * Called once a delivery has reached the database. The heartbeat rides on this, not on every 200:
   * the deliveries the service ignores (CI runs above all, a hundred an hour) must not wake Neon.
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

  let recorded = false;
  try {
    if ((await deps.store.recordEvent('github_webhook', delivery, payload, deps.now)) === 'duplicate') return empty(200);
    recorded = true;
    await applyGithubEvent(deps.store, event, payload);
    await deps.store.touchSource('github_webhook', deps.now, true);
    deps.onStored?.();
  } catch (err) {
    // GitHub does not retry on its own, but a redelivery (by hand, or by the resync) carries the
    // same delivery id: it must be applied, not dropped as already seen.
    if (recorded) await deps.store.forgetEvent('github_webhook', delivery).catch(() => {});
    await deps.store
      .touchSource('github_webhook', deps.now, false, err instanceof Error ? err.message : 'ошибка обработки')
      .catch(() => {});
    return empty(500);
  }

  return empty(200);
}
