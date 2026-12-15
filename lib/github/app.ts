import { createSign } from 'node:crypto';
import { registerRepo, savePr } from '@/lib/ingest/github';
import { docKindOf, parseDoc, type ProjectDoc } from '@/lib/domain/docs';
import { STANDARD_REPO, blockState, pickRuns, type RepoStandard } from '@/lib/domain/standard';
import type { ClosedTask } from '@/lib/domain/week';
import type { DocsState, Store } from '@/lib/store/store';
import { BUFFERED, FLUSHED, type BufferedDelivery } from '@/lib/github/buffer';

const API = 'https://api.github.com';
/** A change this recent may simply have its webhook still on the way. */
const DRIFT_GRACE_MS = 5 * 60_000;

export interface GithubApp {
  /**
   * Reads the truth from GitHub: the open PRs of every installed repository, and the ones stored
   * as open that GitHub no longer lists. Returns `drift`: how many PRs it found closed that a
   * webhook should have reported long ago. Above zero means webhooks are not arriving.
   */
  resync(store: Store, now: Date): Promise<{ drift: number }>;
  /** How many webhook deliveries GitHub could not hand over since `since`. */
  failedDeliveriesSince(since: Date): Promise<number>;
  /** Whether a delivery since `since` was answered 201: written at once, with a drain after it. */
  flushedSince(since: Date): Promise<boolean>;
  /** The deliveries since `since` that were answered 202 and wait in GitHub's log, oldest first. */
  bufferedSince(since: Date): Promise<BufferedDelivery[]>;
  /**
   * Reads what repositories say about themselves by the project standard (docs/project.md,
   * backlog, plans, decisions) from their default branch: the ones marked for a read, or all of
   * them with `all`. An unchanged docs tree costs one call; a changed one, a call per changed file.
   */
  syncDocs(store: Store, now: Date, opts?: { all?: boolean }): Promise<{ read: number; changed: number }>;
  /** File names in a folder of the repository's default branch; none for a missing folder. */
  listFiles(repo: string, dir: string): Promise<string[]>;
  /**
   * Commits a new file to a branch. Resolves with the file's page on GitHub; rejects with
   * `exists` when the path is taken, `denied` when the app may not write there.
   */
  createFile(repo: string, branch: string, path: string, content: string, message: string): Promise<string>;
}

/** Why a file could not be written. */
export class WriteError extends Error {
  constructor(readonly reason: 'exists' | 'denied' | 'failed') {
    super(`write ${reason}`);
  }
}

interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}
/** Stored as the tree of a repository that has no docs folder. */
const NO_DOCS = 'none';

interface RepoInfo {
  full_name: string;
  name?: string;
  default_branch?: string;
}

/** One entry of the app's delivery log. */
interface HookDelivery {
  id: number;
  guid: string;
  delivered_at: string;
  status_code: number;
  event: string;
}
/** Pages of the delivery log read at most, from the newest: a hundred deliveries each. */
const LOG_PAGES = 20;

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** A refusal from GitHub, with its status: a 404 is an answer ("there is no such file"). */
class GithubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The audit summaries the standard asks for (`standard/guides/audit.md`, AUD-4), by their dates. */
const AUDIT = /^archive\/audit-(\d{4}-\d{2}-\d{2})\.md$/;

export function createGithubApp(config: {
  appId: string;
  privateKey: string;
  fetchImpl?: typeof fetch;
}): GithubApp {
  const fetchImpl = config.fetchImpl ?? fetch;
  let installations: { token: string; expiresAt: number; repos: RepoInfo[]; contents?: string }[] | null = null;

  function jwt(): string {
    const iat = Math.floor(Date.now() / 1000) - 60;
    const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64(JSON.stringify({ iat, exp: iat + 600, iss: config.appId }));
    const signature = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(config.privateKey);
    return `${head}.${claims}.${b64(signature)}`;
  }

  async function request(method: string, path: string, token: string, body?: unknown): Promise<Response> {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'warehouse-dispatch',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      let message = detail;
      try {
        message = (JSON.parse(detail) as { message?: string }).message ?? detail;
      } catch {
        /* not JSON */
      }
      throw new GithubError(`GitHub ${method} ${path.split('?')[0]} → ${res.status} ${message}`.trim(), res.status);
    }
    return res;
  }

  async function call<T>(method: string, path: string, token: string): Promise<T> {
    const res = await request(method, path, token);
    if (res.status === 204 || res.status === 202) return undefined as T;
    return (await res.json()) as T;
  }

  /**
   * The app's delivery log from the newest back to `since`, a page at a time; stops early once
   * `enough` says so. GitHub pages it with a cursor in the Link header.
   */
  async function deliveriesSince(since: Date, enough: (d: HookDelivery) => boolean = () => false): Promise<HookDelivery[]> {
    const token = jwt();
    const out: HookDelivery[] = [];
    let path: string | null = '/app/hook/deliveries?per_page=100';
    for (let page = 0; path && page < LOG_PAGES; page++) {
      const res = await request('GET', path, token);
      const list = (await res.json()) as HookDelivery[];
      for (const d of list) {
        if (new Date(d.delivered_at).getTime() < since.getTime()) return out;
        out.push(d);
        if (enough(d)) return out;
      }
      const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
      path = next?.startsWith(API) ? next.slice(API.length) : null;
    }
    return out;
  }

  /** Installations with a live token and their repositories. Tokens last an hour; reuse them. */
  async function load(): Promise<NonNullable<typeof installations>> {
    if (installations && installations.every((i) => i.expiresAt - Date.now() > 5 * 60_000)) return installations;
    const appToken = jwt();
    const list = await call<{ id: number }[]>('GET', '/app/installations?per_page=100', appToken);
    const out: NonNullable<typeof installations> = [];
    for (const inst of list) {
      const t = await call<{ token: string; expires_at: string; permissions?: Record<string, string> }>(
        'POST',
        `/app/installations/${inst.id}/access_tokens`,
        appToken,
      );
      const r = await call<{ repositories: RepoInfo[] }>('GET', '/installation/repositories?per_page=100', t.token);
      out.push({
        token: t.token,
        expiresAt: new Date(t.expires_at).getTime(),
        repos: r.repositories,
        contents: t.permissions?.contents,
      });
    }
    installations = out;
    return out;
  }

  /** The same call, with null for a 404. */
  async function callOrNull<T>(method: string, path: string, token: string): Promise<T | null> {
    try {
      return await call<T>(method, path, token);
    } catch (err) {
      if (err instanceof GithubError && err.status === 404) return null;
      throw err;
    }
  }

  async function syncPr(store: Store, repo: string, number: number, token: string): Promise<void> {
    await savePr(store, repo, await call<unknown>('GET', `/repos/${repo}/pulls/${number}`, token));
  }

  async function syncRepo(store: Store, info: RepoInfo, token: string, now: Date): Promise<number> {
    const repo = info.full_name;
    await registerRepo(store, info);
    const before = await store.loadSnapshot();

    const open = await call<{ number: number }[]>('GET', `/repos/${repo}/pulls?state=open&per_page=100`, token);
    const openNumbers = new Set(open.map((p) => p.number));
    const vanished = before.prs.filter((p) => p.repo === repo && !openNumbers.has(p.number)).map((p) => p.number);
    for (const number of [...openNumbers, ...vanished]) await syncPr(store, repo, number, token);

    // What changed long enough ago that a webhook should already have said so?
    const old = (d: Date | null | undefined) => !!d && now.getTime() - d.getTime() > DRIFT_GRACE_MS;
    let drift = 0;
    for (const number of vanished) {
      const pr = await store.getPr(repo, number);
      if (pr && pr.state !== 'open' && old(pr.updatedAt)) drift++;
    }
    return drift;
  }

  /**
   * Returns whether anything changed, and the date of the newest audit summary when it read the
   * docs tree (undefined when the tree was the same and was not listed).
   */
  async function syncRepoDocs(
    store: Store,
    repo: string,
    root: TreeEntry[],
    known: string | null,
    token: string,
    now: Date,
  ): Promise<{ changed: boolean; audit?: string | null }> {
    const docsSha = root.find((e) => e.path === 'docs' && e.type === 'tree')?.sha ?? NO_DOCS;
    const before = await store.listRepoDocs(repo);
    if (docsSha === known) {
      await store.replaceRepoDocs(repo, before, docsSha, now);
      return { changed: false };
    }
    const docs: ProjectDoc[] = [];
    let audit: string | null = null;
    if (docsSha !== NO_DOCS) {
      const tree = await call<{ tree: TreeEntry[]; truncated?: boolean }>('GET', `/repos/${repo}/git/trees/${docsSha}?recursive=1`, token);
      // A cut-short listing would read as "the rest was deleted".
      if (tree.truncated) throw new Error('GitHub отдал дерево docs не целиком');
      const have = new Map(before.map((d) => [d.path, d]));
      for (const entry of tree.tree) {
        const date = AUDIT.exec(entry.path)?.[1];
        if (date && (audit === null || date > audit)) audit = date;
        const path = `docs/${entry.path}`;
        if (entry.type !== 'blob' || !docKindOf(path)) continue;
        const same = have.get(path);
        if (same && same.blobSha === entry.sha) {
          docs.push(same);
          continue;
        }
        const blob = await call<{ content: string; encoding: string }>('GET', `/repos/${repo}/git/blobs/${entry.sha}`, token);
        const text = Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
        const doc = parseDoc(repo, path, entry.sha, text);
        if (doc) docs.push(doc);
      }
      // A task that left docs/backlog/ for the archive is closed: its archived copy says how.
      const still = new Set(docs.map((d) => d.path));
      const closed: ClosedTask[] = [];
      for (const gone of before.filter((d) => d.kind === 'task' && !still.has(d.path))) {
        const copy = tree.tree.find((e) => e.type === 'blob' && e.path === `archive/backlog/${gone.id}.md`);
        if (!copy) continue;
        const blob = await call<{ content: string; encoding: string }>('GET', `/repos/${repo}/git/blobs/${copy.sha}`, token);
        const archived = parseDoc(repo, gone.path, copy.sha, Buffer.from(blob.content, blob.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8'));
        const pr = archived?.fields.pr;
        closed.push({ id: gone.id, title: archived?.title ?? gone.title, status: archived?.status ?? null, pr: typeof pr === 'number' ? pr : null });
      }
      if (closed.length > 0) await store.recordClosedTasks(repo, closed, now);
    }
    await store.replaceRepoDocs(repo, docs, docsSha, now);
    return { changed: true, audit };
  }

  /**
   * What the repository shows of the standard: its copy of the workflow against Warehouse's, the
   * workflow's last lint and block refresh, the rules block in CLAUDE.md. Three or four calls;
   * CLAUDE.md is read only when it changed since the last check.
   */
  async function readStandard(
    state: DocsState,
    root: TreeEntry[],
    token: string,
    expectedWorkflow: string | null,
    audit: string | null | undefined,
    now: Date,
  ): Promise<RepoStandard> {
    const { repo, defaultBranch: branch } = state;
    const prev = state.standard;
    const claude = root.find((e) => e.path === 'CLAUDE.md' && e.type === 'blob') ?? null;
    let block: RepoStandard['block'] = 'missing';
    if (claude && prev?.claudeSha === claude.sha) block = prev.block;
    else if (claude) {
      const b = await call<{ content: string; encoding: string }>('GET', `/repos/${repo}/git/blobs/${claude.sha}`, token);
      block = blockState(Buffer.from(b.content, b.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8'));
    }
    const ref = encodeURIComponent(branch);
    const wf = await callOrNull<{ sha: string }>('GET', `/repos/${repo}/contents/.github/workflows/standard.yml?ref=${ref}`, token);
    const runs = wf
      ? ((await callOrNull<{ workflow_runs: Parameters<typeof pickRuns>[0] }>(
          'GET',
          `/repos/${repo}/actions/workflows/standard.yml/runs?branch=${ref}&per_page=30`,
          token,
        ))?.workflow_runs ?? [])
      : [];
    return {
      checkedAt: now.toISOString(),
      workflow: !wf ? 'missing' : expectedWorkflow === null || wf.sha === expectedWorkflow ? 'current' : 'outdated',
      ...pickRuns(runs),
      block,
      claudeSha: claude?.sha ?? null,
      lastAudit: audit === undefined ? (prev?.lastAudit ?? null) : audit,
    };
  }

  /** The token of the installation that holds the repository, or null when the app is not in it. */
  async function tokenFor(repo: string): Promise<string | null> {
    return (await installationFor(repo))?.token ?? null;
  }

  async function installationFor(repo: string) {
    const lower = repo.toLowerCase();
    return (await load()).find((i) => i.repos.some((r) => r.full_name.toLowerCase() === lower)) ?? null;
  }

  const enc = (path: string) => path.split('/').map(encodeURIComponent).join('/');

  return {
    async listFiles(repo, dir) {
      const token = await tokenFor(repo);
      if (!token) return [];
      const list = await callOrNull<{ name: string; type: string }[]>('GET', `/repos/${repo}/contents/${enc(dir)}`, token);
      return Array.isArray(list) ? list.filter((e) => e.type === 'file').map((e) => e.name) : [];
    },

    async createFile(repo, branch, path, content, message) {
      // A token minted before the owner granted a permission keeps the old rights for its hour:
      // a refusal from a reused token is asked once more with a fresh one.
      for (let attempt = 0; ; attempt++) {
        const inst = await installationFor(repo);
        if (!inst) throw new WriteError('denied');
        try {
          const res = await request('PUT', `/repos/${repo}/contents/${enc(path)}`, inst.token, {
            message,
            branch,
            content: Buffer.from(content, 'utf8').toString('base64'),
          });
          const out = (await res.json()) as { content?: { html_url?: string } };
          return out.content?.html_url ?? `https://github.com/${repo}/blob/${branch}/${path}`;
        } catch (err) {
          if (err instanceof GithubError) {
            // GitHub answers 422 when the file exists (no sha given), 403 or 404 without the right to write.
            if (err.status === 422) throw new WriteError('exists');
            if (err.status === 403 || err.status === 404) {
              console.warn(`capture: GitHub ${err.status}, installation contents=${inst.contents ?? 'none'}`);
              if (attempt === 0) {
                installations = null;
                continue;
              }
              throw new WriteError('denied');
            }
          }
          throw new WriteError('failed');
        }
      }
    },

    async syncDocs(store, now, opts = {}) {
      const tokens = new Map<string, string>();
      for (const inst of await load()) for (const info of inst.repos) tokens.set(info.full_name, inst.token);
      const failures: string[] = [];
      let read = 0;
      let changed = 0;
      // The workflow every project carries a copy of; unknown when Warehouse is not installed.
      const own = tokens.get(STANDARD_REPO);
      const expectedWorkflow = own
        ? ((await callOrNull<{ sha: string }>('GET', `/repos/${STANDARD_REPO}/contents/standard/workflow.yml`, own).catch(() => null))?.sha ?? null)
        : null;
      for (const state of await store.listDocsState()) {
        const token = tokens.get(state.repo);
        if (!token || (!state.dirty && !opts.all)) continue;
        try {
          read++;
          const root = await call<{ tree: TreeEntry[] }>('GET', `/repos/${state.repo}/git/trees/${encodeURIComponent(state.defaultBranch)}`, token);
          const docs = await syncRepoDocs(store, state.repo, root.tree, state.treeSha, token, now);
          if (docs.changed) changed++;
          // The docs are read; a check of the standard that fails waits for the next read.
          await readStandard(state, root.tree, token, expectedWorkflow, docs.audit, now)
            .then((standard) => store.saveRepoStandard(state.repo, standard))
            .catch(() => {});
        } catch (err) {
          failures.push(`${state.repo}: ${err instanceof Error ? err.message : String(err)}`);
          // Not again in a minute: the next full read tries it, and the board says why meanwhile.
          await store.markDocsDirty(state.repo, false).catch(() => {});
        }
      }
      if (failures.length > 0) throw new Error(failures.join('; '));
      return { read, changed };
    },

    async resync(store, now) {
      const failures: string[] = [];
      let drift = 0;
      for (const inst of await load()) {
        for (const info of inst.repos) {
          try {
            drift += await syncRepo(store, info, inst.token, now);
          } catch (err) {
            failures.push(`${info.full_name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (failures.length > 0) throw new Error(failures.join('; '));
      return { drift };
    },

    async flushedSince(since) {
      return (await deliveriesSince(since, (d) => d.status_code === FLUSHED)).some((d) => d.status_code === FLUSHED);
    },

    async bufferedSince(since) {
      const token = jwt();
      const waiting = (await deliveriesSince(since)).filter((d) => d.status_code === BUFFERED).reverse();
      const out: BufferedDelivery[] = [];
      for (const d of waiting) {
        const full = await call<{ request?: { payload?: unknown } }>('GET', `/app/hook/deliveries/${d.id}`, token);
        out.push({ guid: d.guid, event: d.event, deliveredAt: new Date(d.delivered_at), payload: full.request?.payload ?? null });
      }
      return out;
    },

    async failedDeliveriesSince(since) {
      const list = await call<{ delivered_at: string; status_code: number }[]>('GET', '/app/hook/deliveries?per_page=100', jwt());
      return list.filter(
        (d) => new Date(d.delivered_at).getTime() >= since.getTime() && (d.status_code < 200 || d.status_code >= 300),
      ).length;
    },
  };
}

/** The app as configured in the environment, or null while it is not set up yet. */
export function githubApp(): GithubApp | null {
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) return null;
  // Environment variables often carry the PEM with literal "\n".
  return createGithubApp({ appId, privateKey: privateKey.replace(/\\n/g, '\n') });
}
