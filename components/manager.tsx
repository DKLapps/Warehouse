'use client';

import { useState } from 'react';
import type { TaskRow } from '@/lib/domain/backlog';
import { launchPrompt } from '@/lib/domain/manager';
import { duration } from './format';
import { openClaude } from './open-claude';
import { Chip, EmptyRow, Section, SmallButton, link } from './page';

type LaunchRow = { id: string; repo: string; taskId: string; title: string; status: string; startedAt: string | null; claimedAt: string | null; sessionId: string | null };

/** The manager as /api/backlog gives it (dates as strings). */
export interface ManagerData {
  mode: 'off' | 'propose' | 'auto';
  limits: { daily: number; concurrent: number };
  running: LaunchRow[];
  /** Launches that hold their task while their session waits (for a merge, or stopped). */
  held: LaunchRow[];
  proposals: { task: TaskRow; approved: boolean; launchId: string | null }[];
  skipped: { task: TaskRow; reason: string }[];
  startedToday: number;
}

const MODE: Record<ManagerData['mode'], string> = { off: 'выключен', propose: 'предлагает', auto: 'предлагает' };

async function act(body: unknown): Promise<string | null> {
  try {
    const res = await fetch('/api/manager/action', { method: 'POST', body: JSON.stringify(body) });
    if (res.ok) return null;
    return res.status === 409 ? 'Задачу уже взяли.' : `Не получилось (${res.status}).`;
  } catch {
    return 'Нет связи с сервером.';
  }
}

export function ManagerBlock({ manager: m, onChanged }: { manager: ManagerData; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; web: string | null } | null>(null);
  const [now] = useState(() => Date.now());
  const ago = (iso: string | null) => (iso ? `${duration(Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)))} назад` : '');

  const run = async (key: string, body: unknown) => {
    setBusy(key);
    setError(await act(body));
    setBusy(null);
    onChanged();
  };

  // Everything the browser allows only in the click itself happens first: the clipboard and the app.
  const launch = (key: string, t: TaskRow) => {
    const prompt = launchPrompt(t);
    void navigator.clipboard?.writeText(prompt).catch(() => {});
    const where = openClaude(prompt, (web) =>
      setNotice({ text: 'Claude Desktop не открылся. Задание скопировано: вставьте его в новую сессию.', web }),
    );
    setNotice({
      text: where === 'web' ? 'Задание скопировано: вставьте его в новую сессию Claude.' : 'Задание скопировано и открыто в Claude Desktop.',
      web: null,
    });
    void run(key, { action: 'launch', repo: t.repo, taskId: t.id });
  };

  return (
    <Section
      title="Менеджер"
      aside={
        <span data-testid="manager-mode">
          {MODE[m.mode]} · запущено сегодня: {m.startedToday}
        </span>
      }
    >
      <div className="flex flex-col divide-y divide-border text-sm" data-testid="manager">
        {error && <p className="px-3 py-2 text-destructive">{error}</p>}
        {notice && (
          <p className="px-3 py-2 text-muted-foreground" data-testid="manager-notice">
            {notice.text}
            {notice.web && (
              <>
                {' '}
                <a href={notice.web} target="_blank" rel="noreferrer" className={link}>
                  Открыть Claude в браузере
                </a>
              </>
            )}
          </p>
        )}
        {m.mode === 'off' && <EmptyRow>Менеджер выключен: включите его в настройках.</EmptyRow>}

        {[...m.running.map((l) => ({ l, held: false })), ...m.held.map((l) => ({ l, held: true }))].map(({ l, held }) => (
          <div key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5" data-testid={held ? 'manager-held' : 'manager-running'}>
            {held ? (
              <Chip tone="plain">{!l.sessionId && !l.claimedAt ? 'запущено вами' : 'ждёт вас'}</Chip>
            ) : (
              <Chip tone="good">{l.status === 'started' ? 'идёт' : 'запускается'}</Chip>
            )}
            <span className="min-w-0 flex-1">
              {l.title}
              <span className="block text-xs text-muted-foreground">
                {l.repo.split('/')[1]} · {ago(l.startedAt ?? l.claimedAt)}
                {l.sessionId?.startsWith('session_') && (
                  <>
                    {' · '}
                    <a href={`https://claude.ai/code/${l.sessionId}`} target="_blank" rel="noreferrer" className={link}>
                      сессия
                    </a>
                  </>
                )}
              </span>
            </span>
            <SmallButton disabled={busy !== null} onClick={() => run(l.id, { action: 'release', id: l.id })}>
              Отпустить
            </SmallButton>
          </div>
        ))}

        {m.mode !== 'off' &&
          m.proposals.map(({ task: t, approved }) => {
            const key = `${t.repo}:${t.id}`;
            return (
              <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5" data-testid="manager-proposal">
                <span className="min-w-0 flex-1">
                  <a href={t.url} target="_blank" rel="noreferrer" className={link}>
                    {t.title}
                  </a>
                  <span className="block text-xs text-muted-foreground">
                    {t.project} · приоритет {t.priority ?? '—'} · {t.size}
                    {approved && ' · одобрено'}
                  </span>
                </span>
                <span className="flex gap-1.5">
                  <SmallButton disabled={busy !== null} onClick={() => launch(key, t)}>
                    Запустить
                  </SmallButton>
                  {!approved && (
                    <SmallButton disabled={busy !== null} onClick={() => run(key, { action: 'dismiss', repo: t.repo, taskId: t.id })}>
                      Не сейчас
                    </SmallButton>
                  )}
                </span>
              </div>
            );
          })}

        {m.mode !== 'off' && m.running.length + m.held.length + m.proposals.length === 0 && <EmptyRow>Готовых задач нет.</EmptyRow>}

        {m.skipped.length > 0 && (
          <details className="px-3 py-2.5 text-xs">
            <summary className="cursor-pointer text-muted-foreground">Не подошли: {m.skipped.length}</summary>
            <ul className="mt-2 space-y-1">
              {m.skipped.map((s) => (
                <li key={`${s.task.repo}:${s.task.id}`}>
                  {s.task.project} — {s.task.title}: <span className="text-muted-foreground">{s.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Section>
  );
}
