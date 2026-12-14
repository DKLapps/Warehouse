import { z } from 'zod';
import { captureFile, captureName, captureRepo, localDay, parseCapture } from '@/lib/domain/capture';
import { WriteError, type GithubApp } from '@/lib/github/app';
import type { Store } from '@/lib/store/store';

export interface CaptureDeps {
  store: Store;
  now: Date;
  github: Pick<GithubApp, 'listFiles' | 'createFile'> | null;
}

export type CaptureResult =
  | { ok: true; url: string; title: string; project: string | null }
  /** empty: nothing to write; nowhere: the project has no repository to write to;
   * denied: the app may not write (no right yet); failed: GitHub did not take it. */
  | { ok: false; reason: 'empty' | 'nowhere' | 'denied' | 'failed' };

const BACKLOG = 'docs/backlog';
/** Names tried when another write took the name a moment ago. */
const ATTEMPTS = 3;

/** Writes the owner's note into the project's backlog as an idea: one commit to the default branch. */
export async function captureNote(deps: CaptureDeps, text: string, chosen?: string | null): Promise<CaptureResult> {
  const [snap, docs, settings] = await Promise.all([deps.store.loadSnapshot(), deps.store.listDocs({ bodies: false }), deps.store.getSettings()]);
  if (chosen && !snap.projects.some((p) => p.id === chosen)) return { ok: false, reason: 'nowhere' };
  const note = parseCapture(text, snap.projects, chosen);
  if (!note) return { ok: false, reason: 'empty' };
  const repo = captureRepo(note.projectId, snap.repos, docs);
  if (!repo) return { ok: false, reason: 'nowhere' };
  if (!deps.github) return { ok: false, reason: 'denied' };
  const project = snap.projects.find((p) => p.id === note.projectId)?.name ?? null;
  const today = localDay(deps.now, settings.timezone);
  const content = captureFile(note, today);
  try {
    const taken = await deps.github.listFiles(repo.fullName, BACKLOG);
    for (let i = 0; i < ATTEMPTS; i++) {
      const name = captureName(note.title, today, taken);
      try {
        const url = await deps.github.createFile(repo.fullName, repo.branch, `${BACKLOG}/${name}`, content, `Идея: ${note.title}`);
        await deps.store.markDocsDirty(repo.fullName).catch(() => {});
        return { ok: true, url, title: note.title, project };
      } catch (err) {
        if (!(err instanceof WriteError) || err.reason !== 'exists') throw err;
        taken.push(name);
      }
    }
    return { ok: false, reason: 'failed' };
  } catch (err) {
    return { ok: false, reason: err instanceof WriteError && err.reason === 'denied' ? 'denied' : 'failed' };
  }
}

const Body = z.object({ text: z.string().max(10_000), projectId: z.string().nullable().optional() });

/** POST /api/capture: the form on the site. */
export async function handleCapture(req: Request, deps: CaptureDeps & { isOwner: () => Promise<boolean> }): Promise<Response> {
  if (!(await deps.isOwner())) return new Response(null, { status: 401 });
  let json: unknown = null;
  try {
    json = await req.json();
  } catch {
    /* answered below */
  }
  const body = Body.safeParse(json);
  if (!body.success) return Response.json({ ok: false, reason: 'empty' }, { status: 400 });
  const out = await captureNote(deps, body.data.text, body.data.projectId ?? null);
  const status = out.ok ? 201 : out.reason === 'empty' ? 400 : out.reason === 'nowhere' ? 404 : out.reason === 'denied' ? 403 : 502;
  return Response.json(out, { status, headers: { 'cache-control': 'no-store' } });
}

/** What the bot answers, in words. */
export function captureReply(out: CaptureResult): string {
  if (out.ok) return `Записал${out.project ? ` в ${out.project}` : ''}: «${out.title}»\n${out.url}`;
  switch (out.reason) {
    case 'empty':
      return 'Пустое сообщение: нечего записать.';
    case 'nowhere':
      return 'У проекта не нашёл репозитория с docs/project.md: не знаю, куда записать.';
    case 'denied':
      return 'Не могу записать: приложению GitHub нужно право Contents: Read and write.';
    default:
      return 'GitHub не принял запись, попробуйте ещё раз позже.';
  }
}
