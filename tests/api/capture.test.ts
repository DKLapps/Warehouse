import { beforeEach, describe, expect, it } from 'vitest';
import { captureNote, captureReply, handleCapture, type CaptureDeps } from '@/lib/api/capture';
import { parseDoc } from '@/lib/domain/docs';
import { WriteError } from '@/lib/github/app';
import type { PgStore } from '@/lib/store/pg';
import { testStore } from '../helpers/db';
import { NOW } from '../helpers/factories';

let store: PgStore;
let files: Record<string, string[]>;
let written: { repo: string; branch: string; path: string; content: string; message: string }[];
let refuse: WriteError | null;
let tenraId: string;

const github: NonNullable<CaptureDeps['github']> = {
  listFiles: async (repo) => [...(files[repo] ?? [])],
  createFile: async (repo, branch, path, content, message) => {
    if (refuse) throw refuse;
    const name = path.split('/').pop() as string;
    if (files[repo]?.includes(name)) throw new WriteError('exists');
    (files[repo] ??= []).push(name);
    written.push({ repo, branch, path, content, message });
    return `https://github.com/${repo}/blob/${branch}/${path}`;
  },
};
const deps = (): CaptureDeps => ({ store, now: NOW, github });

beforeEach(async () => {
  ({ store } = await testStore());
  files = {};
  written = [];
  refuse = null;
  tenraId = (await store.ensureRepo('DKLapps/Tenra', 'main', 'Tenra')).projectId;
  await store.ensureRepo('DKLapps/Warehouse', 'main', 'Warehouse');
});

describe('writing a note down', () => {
  it('puts «Tenra: …» into Tenra’s backlog as an idea, in one commit', async () => {
    const out = await captureNote(deps(), 'Tenra: виджет баланса\nНа главном экране телефона.');
    expect(out).toMatchObject({ ok: true, project: 'Tenra', title: 'Виджет баланса' });
    expect(written).toHaveLength(1);
    const w = written[0]!;
    expect(w.repo).toBe('DKLapps/Tenra');
    expect(w.path).toMatch(/^docs\/backlog\/\d{4}-\d{2}-\d{2}-vidzhet-balansa\.md$/);
    expect(w.message).toBe('Идея: Виджет баланса');
    expect(parseDoc(w.repo, w.path, 'x', w.content)).toMatchObject({ status: 'idea', title: 'Виджет баланса', body: 'На главном экране телефона.' });
    expect((await store.listDocsState()).find((d) => d.repo === 'DKLapps/Tenra')?.dirty).toBe(true);
  });

  it('a note with no project waits in Warehouse; a picked project wins', async () => {
    await captureNote(deps(), 'Сервис для заметок');
    await captureNote(deps(), 'Ещё одно', tenraId);
    expect(written.map((w) => w.repo)).toEqual(['DKLapps/Warehouse', 'DKLapps/Tenra']);
  });

  it('takes the next name when the one it chose is taken', async () => {
    await captureNote(deps(), 'Tenra: export');
    await captureNote(deps(), 'Tenra: export');
    expect(written.map((w) => w.path.replace(/.*\d-/, ''))).toEqual(['export.md', 'export-2.md']);
  });

  it('says why when it cannot write', async () => {
    expect(await captureNote(deps(), '   ')).toEqual({ ok: false, reason: 'empty' });
    expect(await captureNote(deps(), 'x', 'no-such-project')).toEqual({ ok: false, reason: 'nowhere' });
    expect(await captureNote({ ...deps(), github: null }, 'x')).toEqual({ ok: false, reason: 'denied' });
    refuse = new WriteError('denied');
    expect(await captureNote(deps(), 'x')).toEqual({ ok: false, reason: 'denied' });
    refuse = new WriteError('failed');
    expect(await captureNote(deps(), 'x')).toEqual({ ok: false, reason: 'failed' });
    expect(written).toEqual([]);
  });

  it('the bot’s answer names the project and links the file, or says what is missing', () => {
    expect(captureReply({ ok: true, url: 'https://github.com/x', title: 'Виджет', project: 'Tenra' })).toBe('Записал в Tenra: «Виджет»\nhttps://github.com/x');
    expect(captureReply({ ok: false, reason: 'denied' })).toContain('Contents: Read and write');
  });
});

describe('POST /api/capture', () => {
  const req = (body: unknown) => new Request('https://w.example/api/capture', { method: 'POST', body: JSON.stringify(body) });

  it('a stranger gets an empty 401 and nothing is written', async () => {
    const res = await handleCapture(req({ text: 'x' }), { ...deps(), isOwner: async () => false });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
    expect(written).toEqual([]);
  });

  it('the owner gets 201 with the file’s address', async () => {
    const res = await handleCapture(req({ text: 'Идея', projectId: tenraId }), { ...deps(), isOwner: async () => true });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { url: string }).url).toContain('DKLapps/Tenra');
  });

  it('a body it cannot read is a 400, no right to write a 403', async () => {
    expect((await handleCapture(req({ nope: 1 }), { ...deps(), isOwner: async () => true })).status).toBe(400);
    refuse = new WriteError('denied');
    expect((await handleCapture(req({ text: 'x' }), { ...deps(), isOwner: async () => true })).status).toBe(403);
  });
});
