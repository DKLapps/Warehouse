import { z } from 'zod';
import { verifyBearer } from '@/lib/auth/bearer';
import { buildBacklogView } from '@/lib/domain/backlog';
import { launchPrompt, planLaunches, type ManagerMode, type ManagerPlan } from '@/lib/domain/manager';
import { estimateQueue, isMacJob } from '@/lib/domain/queue';
import type { Store } from '@/lib/store/store';
import type { OwnerDeps } from './owner-api';

/**
 * The manager's endpoints. The owner launches, puts off and releases from the backlog page; an
 * executor — a Claude session with the report token its environment's proxy adds — can claim what
 * was approved and report the sessions it started (docs/manager.md).
 */

const empty = (status: number) => new Response(null, { status });
const json = (data: unknown) => Response.json(data, { headers: { 'cache-control': 'no-store' } });

export interface ManagerState {
  plan: ManagerPlan;
  mode: ManagerMode;
  limits: { daily: number; concurrent: number };
}

const HISTORY_DAYS = 30;

export async function managerState(store: Store, now: Date): Promise<ManagerState> {
  const [snap, docs, settings, history, launches] = await Promise.all([
    store.loadSnapshot(now),
    store.listDocs({ bodies: false }).catch(() => []),
    store.getSettings(),
    store.loadJobHistory(now),
    store.listLaunches(new Date(now.getTime() - HISTORY_DAYS * 86_400_000)),
  ]);
  const view = buildBacklogView(snap.projects, snap.repos, docs, now);
  const queue = estimateQueue({ runs: snap.runs, jobs: snap.jobs, history, sessions: snap.sessions }, now, settings);
  const plan = planLaunches(
    {
      tasks: view.projects.flatMap((p) => p.tasks),
      launches,
      openPrs: snap.prs.filter((p) => p.state === 'open').map((p) => ({ repo: p.repo, branch: p.branch, title: p.title, number: p.number })),
      sessions: snap.sessions.map((s) => ({ id: s.id, state: s.state, archived: s.archived })),
      macRepos: new Set([...history, ...snap.jobs].filter((j) => isMacJob(j.labels)).map((j) => j.repo)),
      macWaiting: queue.waiting > 0,
    },
    { mode: settings.managerMode, dailyLimit: settings.managerDailyLimit, concurrentLimit: settings.managerConcurrentLimit },
    now,
  );
  return { plan, mode: settings.managerMode, limits: { daily: settings.managerDailyLimit, concurrent: settings.managerConcurrentLimit } };
}

/** What the backlog page shows about the manager. */
export function managerView(s: ManagerState) {
  return {
    mode: s.mode,
    limits: s.limits,
    running: s.plan.running,
    held: s.plan.held,
    // The first few candidates, and every approved one wherever it stands.
    proposals: s.plan.candidates.filter((c, i) => i < s.limits.daily || c.launch).map((c) => ({
      task: c.task,
      approved: c.launch !== null,
      launchId: c.launch?.id ?? null,
    })),
    skipped: s.plan.skipped,
    startedToday: s.plan.startedToday,
  };
}

interface BotDeps {
  store: Store;
  now: Date;
  token: string;
}

export async function handleManagerClaim(req: Request, deps: BotDeps): Promise<Response> {
  if (!verifyBearer(req, deps.token)) return empty(401);
  const { store, now } = deps;
  const { plan, mode } = await managerState(store, now);
  if (mode === 'off' || plan.toClaim.length === 0) return json({ launches: [] });
  const ids = plan.toClaim.flatMap((c) => (c.launch ? [c.launch.id] : []));
  const fresh = plan.toClaim
    .filter((c) => !c.launch)
    .map((c) => ({ repo: c.task.repo, taskId: c.task.id, title: c.task.title, projectId: c.task.projectId }));
  const taken = await store.claimLaunches(ids, fresh, now);
  const byKey = new Map(plan.toClaim.map((c) => [`${c.task.repo}:${c.task.id}`, c.task]));
  return json({
    launches: taken.flatMap((l) => {
      const task = byKey.get(`${l.repo}:${l.taskId}`);
      if (!task) return [];
      return [{ id: l.id, repo: l.repo, sourceUrl: `https://github.com/${l.repo}`, title: task.title, prompt: launchPrompt(task), environmentName: task.project }];
    }),
  });
}

const Started = z.union([
  z.object({ id: z.string().min(1).max(100), sessionId: z.string().min(1).max(200) }).strict(),
  z.object({ id: z.string().min(1).max(100), error: z.string().min(1).max(2000) }).strict(),
]);

export async function handleManagerStarted(req: Request, deps: BotDeps): Promise<Response> {
  if (!verifyBearer(req, deps.token)) return empty(401);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return empty(400);
  }
  const parsed = Started.safeParse(body);
  if (!parsed.success) return empty(400);
  const b = parsed.data;
  const ok = 'sessionId' in b ? await deps.store.markStarted(b.id, b.sessionId, deps.now) : await deps.store.markFailed(b.id, b.error, deps.now);
  return empty(ok ? 204 : 404);
}

const Action = z.union([
  z.object({ action: z.enum(['approve', 'dismiss', 'launch']), repo: z.string().min(1), taskId: z.string().min(1) }).strict(),
  z.object({ action: z.literal('release'), id: z.string().min(1) }).strict(),
]);

export async function handleManagerAction(req: Request, deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return empty(400);
  }
  const parsed = Action.safeParse(body);
  if (!parsed.success) return empty(400);
  const a = parsed.data;
  const { store, now } = deps;
  if (a.action === 'release') return empty((await store.releaseLaunch(a.id, now)) ? 204 : 404);

  const { plan } = await managerState(store, now);
  if (a.action === 'launch') {
    // Only what the manager offers now: not a task with a PR of it, or one a launch already holds.
    const c = plan.candidates.find((x) => x.task.repo === a.repo && x.task.id === a.taskId);
    if (!c) {
      const taken = plan.skipped.some((x) => x.task.repo === a.repo && x.task.id === a.taskId);
      return empty(taken ? 409 : 404);
    }
    const t = { repo: c.task.repo, taskId: c.task.id, title: c.task.title, projectId: c.task.projectId };
    if ((await store.startByOwner(t, now)) !== 'ok') return empty(409);
    return json({ prompt: launchPrompt(c.task) });
  }
  // Only a task the manager would offer can be approved or put off: not an idea, not a taken one.
  const known = [...plan.candidates.map((c) => c.task), ...plan.skipped.map((s) => s.task)].find((t) => t.repo === a.repo && t.id === a.taskId);
  if (!known) return empty(404);
  const t = { repo: known.repo, taskId: known.id, title: known.title, projectId: known.projectId };
  if (a.action === 'dismiss') {
    await store.dismissLaunch(t, now);
    return empty(204);
  }
  return empty((await store.approveLaunch(t, now)) === 'ok' ? 204 : 409);
}
