import { beforeEach, describe, expect, it } from 'vitest';
import { applyGithubEvent } from '@/lib/ingest/github';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';
import {
  installationReposEvent,
  pullRequestEvent,
  pushEvent,
  repository,
  repositoryRenamedEvent,
  workflowRunEvent,
} from '../fixtures/github';

const REPO = 'dkicekeeper/Platina';
let store: PgStore;
beforeEach(async () => {
  ({ store } = await testStore());
});
const apply = (event: string, payload: unknown) => applyGithubEvent(store, event, payload);

describe('pull_request', () => {
  it('opened → an open PR with its branch, head and dates', async () => {
    await apply('pull_request', pullRequestEvent('opened'));
    expect(await store.getPr(REPO, 3)).toEqual({
      repo: REPO,
      number: 3,
      title: 'Add an InfoTip to trophy rarity',
      branch: 'claude/infotip-a1',
      headSha: 'aaa111',
      state: 'open',
      draft: false,
      mergeable: null,
      checks: 'none',
      openedAt: new Date('2026-11-25T05:30:00Z'),
      updatedAt: new Date('2026-11-25T06:00:00Z'),
      sessionId: null,
    });
  });

  it('registers the repository with its default branch and a project named after it', async () => {
    await apply('pull_request', pullRequestEvent('opened'));
    const snap = await store.loadSnapshot();
    expect(snap.repos).toMatchObject([{ fullName: REPO, defaultBranch: 'main' }]);
    expect(snap.projects.map((p) => p.name)).toEqual(['Platina']);
  });

  it('closed with merged=true is merged; closed without is closed', async () => {
    await apply('pull_request', pullRequestEvent('closed', { state: 'closed', merged: true, updated_at: '2026-11-25T07:00:00Z' }));
    expect((await store.getPr(REPO, 3))?.state).toBe('merged');
    await apply('pull_request', pullRequestEvent('closed', { number: 4, state: 'closed' }));
    expect((await store.getPr(REPO, 4))?.state).toBe('closed');
  });

  it('a closed PR is not reopened by an older event arriving late', async () => {
    await apply('pull_request', pullRequestEvent('closed', { state: 'closed', merged: true, updated_at: '2026-11-25T07:00:00Z' }));
    await apply('pull_request', pullRequestEvent('synchronize', { updated_at: '2026-11-25T06:30:00Z' }));
    expect((await store.getPr(REPO, 3))?.state).toBe('merged');
  });

  it('a genuinely newer reopened event does reopen it', async () => {
    await apply('pull_request', pullRequestEvent('closed', { state: 'closed', updated_at: '2026-11-25T07:00:00Z' }));
    await apply('pull_request', pullRequestEvent('reopened', { updated_at: '2026-11-25T08:00:00Z' }));
    expect((await store.getPr(REPO, 3))?.state).toBe('open');
  });

  it('keeps what GitHub did not resend: mergeable for the same head, and the linked session', async () => {
    await apply('pull_request', pullRequestEvent('opened', { mergeable: true }));
    const stored = await store.getPr(REPO, 3);
    await store.upsertPr({ ...stored!, sessionId: 'session_a' });
    await apply('pull_request', pullRequestEvent('edited', { title: 'New title', updated_at: '2026-11-25T06:10:00Z' }));
    expect(await store.getPr(REPO, 3)).toMatchObject({ title: 'New title', mergeable: true, sessionId: 'session_a' });
  });

  it('a new head forgets mergeable', async () => {
    await apply('pull_request', pullRequestEvent('opened', { mergeable: true }));
    await apply(
      'pull_request',
      pullRequestEvent('synchronize', { head: { ref: 'claude/infotip-a1', sha: 'bbb222' }, updated_at: '2026-11-25T06:10:00Z' }),
    );
    expect(await store.getPr(REPO, 3)).toMatchObject({ headSha: 'bbb222', mergeable: null });
  });

  it('draft and ready-for-review follow the payload', async () => {
    await apply('pull_request', pullRequestEvent('opened', { draft: true }));
    expect((await store.getPr(REPO, 3))?.draft).toBe(true);
    await apply('pull_request', pullRequestEvent('ready_for_review', { draft: false, updated_at: '2026-11-25T06:10:00Z' }));
    expect((await store.getPr(REPO, 3))?.draft).toBe(false);
  });
});

describe('push to the default branch', () => {
  it('asks for the docs of the repository to be read again', async () => {
    await store.ensureRepo(REPO, 'main', 'Platina');
    const repo = (await store.listDocsState()).find((r) => r.repo === REPO);
    await store.replaceRepoDocs(REPO, [], 'none', NOW);
    await apply('push', pushEvent({ ref: 'refs/heads/claude/side' }));
    expect((await store.listDocsState()).find((r) => r.repo === repo!.repo)?.dirty).toBe(false);
    await apply('push', pushEvent({ ref: 'refs/heads/main' }));
    expect((await store.listDocsState()).find((r) => r.repo === repo!.repo)?.dirty).toBe(true);
  });

  it('changes nothing about the pull requests: builds and merge state are not followed', async () => {
    await store.ensureRepo(REPO, 'main', 'Platina');
    await apply('pull_request', pullRequestEvent('opened', { mergeable: true }));
    await apply('push', pushEvent({ ref: 'refs/heads/main', after: 'ccc333' }));
    await apply('push', pushEvent());
    expect(await store.getPr(REPO, 3)).toMatchObject({ mergeable: true, headSha: 'aaa111' });
  });
});

describe('installation', () => {
  it('each added repository gets a project named after it', async () => {
    await apply('installation_repositories', installationReposEvent(['dkicekeeper/Tenra', 'dkicekeeper/Dalada']));
    const snap = await store.loadSnapshot();
    expect(snap.projects.map((p) => p.name).sort()).toEqual(['Dalada', 'Tenra']);
  });

  it('an installation event lists its repositories under `repositories`', async () => {
    await apply('installation', { action: 'created', repositories: [{ full_name: 'dkicekeeper/DesignKit', name: 'DesignKit' }] });
    expect((await store.loadSnapshot()).repos.map((r) => r.fullName)).toEqual(['dkicekeeper/DesignKit']);
  });
});

describe('robustness', () => {
  it('ignores events it does not know', async () => {
    await expect(apply('star', { action: 'created', repository: repository() })).resolves.toBeUndefined();
  });

  it('ignores a known event whose body is missing what it needs', async () => {
    await expect(apply('pull_request', { action: 'opened' })).resolves.toBeUndefined();
    await expect(apply('workflow_run', workflowRunEvent('completed'))).resolves.toBeUndefined();
    await expect(apply('push', null)).resolves.toBeUndefined();
    expect((await store.loadSnapshot()).prs).toEqual([]);
  });
});

describe('push before the docs migration has run', () => {
  it('is still answered without an error', async () => {
    const broken = Object.assign(Object.create(store), { markDocsDirty: () => Promise.reject(new Error('column "docs_dirty" does not exist')) });
    await store.ensureRepo(REPO, 'main', 'Platina');
    await expect(applyGithubEvent(broken, 'push', pushEvent({ ref: 'refs/heads/main' }))).resolves.toBeUndefined();
  });
});

describe('a renamed repository', () => {
  const NEW = 'dkicekeeper/PSPlatina';

  async function stocked() {
    await apply('pull_request', pullRequestEvent('opened'));
    return (await store.getRepo(REPO))!;
  }

  it('the renamed event moves its PRs to the new name and keeps its project', async () => {
    const before = await stocked();
    await apply('repository', repositoryRenamedEvent('Platina', 'PSPlatina'));
    expect(await store.getRepo(REPO)).toBeNull();
    expect(await store.getRepo(NEW)).toMatchObject({ projectId: before.projectId });
    expect(await store.getPr(NEW, 3)).not.toBeNull();
    const snap = await store.loadSnapshot();
    expect(snap.projects).toHaveLength(1);
  });

  it('an event under the new name before the renamed event is recognised by the repository id', async () => {
    const before = await stocked();
    const underNewName = {
      ...pullRequestEvent('opened', { number: 4, head: { ref: 'claude/x', sha: 'ddd444' } }),
      repository: repository({ full_name: NEW, name: 'PSPlatina' }),
    };
    await apply('pull_request', underNewName);
    expect(await store.getRepo(REPO)).toBeNull();
    expect(await store.getRepo(NEW)).toMatchObject({ projectId: before.projectId });
    expect(await store.getPr(NEW, 3)).not.toBeNull();
    expect(await store.getPr(NEW, 4)).not.toBeNull();
    expect((await store.loadSnapshot()).projects).toHaveLength(1);
  });

  it('keeps the project documents and the items of the repository under the new name', async () => {
    await stocked();
    const doc = {
      repo: REPO, path: 'docs/project.md', kind: 'project' as const, id: 'project', title: 'Platina',
      status: 'development', fields: {}, body: '', blobSha: 'a',
    };
    await store.replaceRepoDocs(REPO, [doc], 't1', NOW);
    await store.applyItemChanges(
      {
        insert: [{ key: `pr:${REPO}#3`, kind: 'release_behind', level: 'request', projectId: null, text: 'PR #3', sessionId: null, pr: { repo: REPO, number: 3 }, repo: REPO, since: NOW }],
        update: [],
      },
      NOW,
    );
    await apply('repository', repositoryRenamedEvent('Platina', 'PSPlatina'));
    expect((await store.listRepoDocs(NEW)).map((d) => d.path)).toEqual(['docs/project.md']);
    expect((await store.listDocsState()).find((d) => d.repo === NEW)).toMatchObject({ dirty: true, treeSha: 't1' });
    const items = await store.loadItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: `pr:${NEW}#3`, repo: NEW, pr: { repo: NEW, number: 3 } });
  });

  it('keeps the closed tasks of the repository under the new name', async () => {
    await stocked();
    await store.recordClosedTasks(REPO, [{ id: '2026-12-01-x', title: 'X', status: 'done', pr: 3 }], NOW);
    await apply('repository', repositoryRenamedEvent('Platina', 'PSPlatina'));
    expect((await store.listClosedTasks(new Date(0))).map((t) => t.repo)).toEqual([NEW]);
  });

  it('before the id column exists, events still register the repository by name', async () => {
    const noIdColumn = Object.assign(Object.create(store), {
      getRepoByGithubId: () => Promise.reject(new Error('column "github_id" does not exist')),
      setRepoGithubId: () => Promise.reject(new Error('column "github_id" does not exist')),
    });
    await applyGithubEvent(noIdColumn, 'pull_request', pullRequestEvent('opened'));
    expect(await store.getPr(REPO, 3)).not.toBeNull();
  });

  it('a different repository with a different id stays a different repository', async () => {
    await stocked();
    await apply('installation_repositories', { action: 'added', repositories_added: [{ id: 2002, full_name: 'dkicekeeper/Other', name: 'Other' }] });
    expect(await store.getRepo(REPO)).not.toBeNull();
    expect(await store.getRepo('dkicekeeper/Other')).not.toBeNull();
  });
});
