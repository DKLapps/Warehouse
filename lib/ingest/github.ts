import { z } from 'zod';
import type { PullRequest } from '@/lib/domain/types';
import type { Store } from '@/lib/store/store';

// The same objects arrive in webhooks and from the REST API, so one set of readers serves both.

const Repository = z.object({
  id: z.number().int().optional(),
  full_name: z.string(),
  name: z.string().optional(),
  default_branch: z.string().optional(),
});

export const GithubPr = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  mergeable: z.boolean().nullish(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  created_at: z.string(),
  updated_at: z.string(),
});

export async function registerRepo(store: Store, repo: z.infer<typeof Repository>): Promise<void> {
  // A repository GitHub knows by the same id under another name was renamed: move it, so it keeps
  // its project and history instead of starting a new project beside an empty old one.
  if (repo.id !== undefined) {
    // Before migration 0005 the column is not there: the repository is still registered by name.
    const byId = await store.getRepoByGithubId(repo.id).catch(() => null);
    if (byId && byId.fullName !== repo.full_name) await store.renameRepo(byId.fullName, repo.full_name);
  }
  const name = repo.name ?? repo.full_name.split('/')[1] ?? repo.full_name;
  const known = await store.getRepo(repo.full_name);
  await store.ensureRepo(repo.full_name, repo.default_branch ?? known?.defaultBranch ?? 'main', name);
  if (repo.id !== undefined) await store.setRepoGithubId(repo.full_name, repo.id).catch(() => {});
}

const RenamedEvent = z.object({
  action: z.literal('renamed'),
  changes: z.object({ repository: z.object({ name: z.object({ from: z.string() }) }) }),
  repository: Repository,
});

/**
 * Stores a pull request as GitHub describes it. Events can arrive late and out of order, so a
 * description older than the stored one is dropped.
 */
export async function savePr(store: Store, repo: string, raw: unknown): Promise<PullRequest | null> {
  const parsed = GithubPr.safeParse(raw);
  if (!parsed.success) return null;
  const p = parsed.data;
  const updatedAt = new Date(p.updated_at);
  const existing = await store.getPr(repo, p.number);
  if (existing && existing.updatedAt.getTime() > updatedAt.getTime()) return existing;

  const sameHead = existing?.headSha === p.head.sha;
  const pr: PullRequest = {
    repo,
    number: p.number,
    title: p.title,
    branch: p.head.ref,
    headSha: p.head.sha,
    state: p.merged || p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed',
    draft: p.draft ?? false,
    mergeable: p.mergeable ?? (sameHead ? existing?.mergeable ?? null : null),
    checks: existing?.checks ?? 'none',
    openedAt: new Date(p.created_at),
    updatedAt,
    sessionId: existing?.sessionId ?? null,
  };
  await store.upsertPr(pr);
  return pr;
}

const PushEvent = z.object({
  ref: z.string(),
  after: z.string(),
  deleted: z.boolean().optional(),
  repository: Repository,
});

const InstallationRepos = z.object({
  repositories: z.array(Repository).optional(),
  repositories_added: z.array(Repository).optional(),
});

/**
 * Applies one GitHub webhook. Unknown events and bodies missing what the service needs are
 * ignored: GitHub sends many shapes, and a surprise must not turn into a failed delivery.
 */
export async function applyGithubEvent(store: Store, event: string, payload: unknown): Promise<void> {
  const body = z.object({ repository: Repository.optional() }).passthrough().safeParse(payload);
  if (!body.success) return;
  const repository = body.data.repository;
  const data = body.data as Record<string, unknown>;

  if (event === 'installation' || event === 'installation_repositories') {
    const list = InstallationRepos.safeParse(payload);
    if (!list.success) return;
    for (const r of [...(list.data.repositories ?? []), ...(list.data.repositories_added ?? [])]) {
      await registerRepo(store, r);
    }
    return;
  }

  if (!repository) return;
  const repo = repository.full_name;

  switch (event) {
    case 'repository': {
      const renamed = RenamedEvent.safeParse(payload);
      if (!renamed.success) return;
      const owner = repo.split('/')[0];
      const from = `${owner}/${renamed.data.changes.repository.name.from}`;
      // Repositories stored before their id was known are found by the old name.
      if ((await store.getRepo(from)) && !(await store.getRepo(repo))) await store.renameRepo(from, repo);
      await registerRepo(store, repository);
      return;
    }
    case 'pull_request': {
      if (!GithubPr.safeParse(data.pull_request).success) return;
      await registerRepo(store, repository);
      await savePr(store, repo, data.pull_request);
      return;
    }
    case 'push': {
      const push = PushEvent.safeParse(payload);
      if (!push.success || push.data.deleted || !push.data.ref.startsWith('refs/heads/')) return;
      const branch = push.data.ref.slice('refs/heads/'.length);
      // A push to the default branch may have changed the project's docs: read them at the next tick.
      const known = await store.getRepo(repo);
      // Never at the price of the push itself: the hourly full read covers a mark that failed.
      if (known && known.defaultBranch === branch) await store.markDocsDirty(repo).catch(() => {});
      return;
    }
    default:
      return;
  }
}
