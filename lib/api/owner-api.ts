import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { buildBacklogView, summarizeBacklog } from '@/lib/domain/backlog';
import { releaseBoard } from '@/lib/domain/releases';
import { loadReleases } from './releases';
import { standardSummary } from '@/lib/domain/standard';
import { buildBoardView } from '@/lib/domain/board';
import { dismissPatch, snoozePatch } from '@/lib/domain/items';
import type { GithubApp } from '@/lib/github/app';
import type { Store } from '@/lib/store/store';

export interface OwnerDeps {
  store: Store;
  now: Date;
  /** The real check: is the request from the signed-in owner. */
  isOwner: () => Promise<boolean>;
  github: GithubApp | null;
}

const MINUTE = 60_000;
const LINK_CODE_MINUTES = 15;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const empty = (status: number) => new Response(null, { status });
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/** 08:00 on the next calendar day in the given time zone. */
export function nextMorning(now: Date, timezone: string): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wallAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const offset = wallAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day') + 1, 8, 0, 0) - offset);
}

export async function handleBoard(deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const { store, now } = deps;
  const [snap, items, sources] = await Promise.all([store.loadSnapshot(), store.loadItems(), store.getSources()]);
  // Right after a deploy the table may not exist yet (the tick creates it): the board must still open.
  const [docs, docsState] = await Promise.all([store.listDocs({ bodies: false }).catch(() => []), store.listDocsState().catch(() => [])]);
  const view = buildBacklogView(snap.projects, snap.repos, docs, now);
  const backlog = summarizeBacklog(view);
  const standard = standardSummary(snap.projects, snap.repos, docsState, view);
  const releases = releaseBoard((await loadReleases(store, snap, now)).summaries, now);
  return json({ ...buildBoardView(snap, items, sources, now), backlog, standard, releases });
}

/** Tasks, plans and decisions of every project, as their repositories hold them. */
export async function handleBacklog(deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const { store, now } = deps;
  const [snap, docs, state] = await Promise.all([
    store.loadSnapshot(),
    store.listDocs().catch(() => []),
    store.listDocsState().catch(() => []),
  ]);
  const read = state.map((s) => s.syncedAt?.getTime() ?? 0).filter((t) => t > 0);
  return json({
    ...buildBacklogView(snap.projects, snap.repos, docs, now),
    syncedAt: read.length > 0 ? new Date(Math.max(...read)).toISOString() : null,
  });
}

const ItemAction = z.union([
  z.object({ action: z.literal('dismiss') }).strict(),
  z.object({ action: z.literal('snooze'), until: z.enum(['tomorrow', 'week']) }).strict(),
]);

export async function handleItemAction(req: Request, id: string, deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const parsed = ItemAction.safeParse(await body(req));
  if (!parsed.success) return empty(400);
  const item = await deps.store.getItem(id);
  if (!item || item.status === 'resolved') return empty(404);
  if (parsed.data.action === 'dismiss') {
    await deps.store.patchItem(id, dismissPatch(item));
  } else {
    const settings = await deps.store.getSettings();
    const until =
      parsed.data.until === 'week'
        ? new Date(deps.now.getTime() + 7 * 1440 * MINUTE)
        : nextMorning(deps.now, settings.timezone);
    await deps.store.patchItem(id, snoozePatch(until));
  }
  return empty(204);
}

export async function handleSettingsGet(deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const [settings, snap, sources] = await Promise.all([
    deps.store.getSettings(),
    deps.store.loadSnapshot(),
    deps.store.getSources(),
  ]);
  const link = settings.telegramLinkCode;
  return json({
    settings: {
      quietStart: settings.quietStart,
      quietEnd: settings.quietEnd,
      timezone: settings.timezone,
    },
    telegram: {
      bound: settings.telegramChatId !== null,
      linkCode: link && link.expiresAt.getTime() > deps.now.getTime() ? link : null,
    },
    projects: snap.projects.map((p) => ({
      id: p.id,
      name: p.name,
      repos: snap.repos.filter((r) => r.projectId === p.id).map((r) => r.fullName),
    })),
    sources,
    metrics: {
      trialCostLimit: settings.metricsTrialCostLimit,
      inDigest: settings.metricsInDigest,
      revenuecatProjects: Object.entries(settings.revenuecatProjects).map(([id, p]) => ({ id, name: p.name, projectId: p.projectId })),
    },
  });
}

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const SettingsAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    settings: z
      .object({
        quietStart: HHMM,
        quietEnd: HHMM,
        metricsTrialCostLimit: z.number().positive().max(100_000),
        metricsInDigest: z.boolean(),
      })
      .partial()
      .strict(),
  }),
  z.object({ action: z.literal('linkTelegram') }),
  z.object({ action: z.literal('unlinkTelegram') }),
  z.object({ action: z.literal('renameProject'), projectId: z.string().min(1), name: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal('moveRepo'), repo: z.string().min(1), projectId: z.string().min(1) }),
  z.object({ action: z.literal('linkRevenueCat'), revenuecatId: z.string().min(1), projectId: z.string().min(1).nullable() }),
]);

export async function handleSettingsPost(req: Request, deps: OwnerDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const parsed = SettingsAction.safeParse(await body(req));
  if (!parsed.success) return empty(400);
  const { store, now } = deps;
  const a = parsed.data;

  const projectExists = async (id: string) => (await store.loadSnapshot()).projects.some((p) => p.id === id);

  switch (a.action) {
    case 'update':
      await store.patchSettings(a.settings);
      return empty(204);
    case 'linkTelegram': {
      const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
      const expiresAt = new Date(now.getTime() + LINK_CODE_MINUTES * MINUTE);
      await store.patchSettings({ telegramLinkCode: { code, expiresAt } });
      return json({ code, expiresAt });
    }
    case 'unlinkTelegram':
      await store.patchSettings({ telegramChatId: null, telegramLinkCode: null });
      return empty(204);
    case 'renameProject':
      if (!(await projectExists(a.projectId))) return empty(400);
      await store.renameProject(a.projectId, a.name);
      return empty(204);
    case 'moveRepo':
      if (!(await projectExists(a.projectId)) || !(await store.getRepo(a.repo))) return empty(400);
      await store.moveRepo(a.repo, a.projectId);
      return empty(204);
    case 'linkRevenueCat': {
      const { revenuecatProjects } = await store.getSettings();
      const known = revenuecatProjects[a.revenuecatId];
      if (!known || (a.projectId !== null && !(await projectExists(a.projectId)))) return empty(400);
      await store.patchSettings({ revenuecatProjects: { ...revenuecatProjects, [a.revenuecatId]: { ...known, projectId: a.projectId } } });
      return empty(204);
    }
  }
}
