'use client';

import Link from 'next/link';
import type { ProjectView } from '@/lib/domain/board';
import { projectCards, type ProjectCard, type TaskSegments } from '@/lib/domain/overview';
import { cn } from '@/lib/utils';
import { useBoardData } from './board-data';
import { Milestone } from './backlog';
import { ReleaseLine } from './releases';
import { duration, plural, stageLabel } from './format';
import { AUDIT_PROMPT } from '@/lib/domain/standard';
import { HandOffText, useHandOff } from './hand-off';
import { Chip, EmptyRow, Notice, Page, SmallButton, link } from './page';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

/**
 * All projects side by side, a row each: what waits for the owner, the tasks, CI and how recently
 * anything happened. A row opens the project's own page; the sidebar lists the same pages.
 */
export function Projects() {
  const { board, offline } = useBoardData();
  const cards = board ? projectCards(board) : [];
  const { notice, handOff } = useHandOff();
  const audit = board?.standard?.lastAudit ?? null;
  return (
    <Page
      title="Проекты"
      wide
      aside={
        board && (
          <>
            <span data-testid="last-audit">{audit ? `последний аудит: ${audit}` : 'аудита ещё не было'}</span>
            <SmallButton onClick={() => handOff(AUDIT_PROMPT)}>Провести аудит</SmallButton>
          </>
        )
      }
    >
      {notice && <HandOffText notice={notice} testid="audit-notice" className="text-sm text-muted-foreground" />}
      {board?.warnings.map((w) => (
        <Notice key={w}>{w}</Notice>
      ))}
      {!board && !offline && <Skeleton className="h-64 w-full rounded-xl" />}
      {board && cards.length === 0 && (
        <Card>
          <EmptyRow>Проектов пока нет: они появятся, когда приложение GitHub сообщит о репозиториях.</EmptyRow>
        </Card>
      )}
      {board && cards.length > 0 && (
        <Card size="sm" className="gap-0 py-0">
          <div
            aria-hidden
            className="hidden border-b px-4 py-2 text-xs text-muted-foreground md:grid md:grid-cols-[minmax(9rem,1.2fr)_5.5rem_minmax(11rem,2fr)_7.5rem_6rem_7rem_6rem] md:gap-4"
          >
            <span>Проект</span>
            <span>Ждёт вас</span>
            <span>Задачи</span>
            <span>Стандарт</span>
            <span>CI</span>
            <span>Сессии · PR</span>
            <span>Активность</span>
          </div>
          <ul className="divide-y divide-border">
            {cards.map((c) => (
              <ProjectRow key={c.id ?? 'none'} card={c} />
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}

function ProjectRow({ card: c }: { card: ProjectCard }) {
  const cells = (
    <>
      <span className="min-w-0">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium">{c.name}</span>
          {c.stage && <span className="text-xs text-muted-foreground">{stageLabel(c.stage)}</span>}
        </span>
        <Milestone next={c.next} compact />
        <ReleaseLine rows={c.releases} />
      </span>
      <span>
        {c.requests > 0 ? <Chip tone="strong">{c.requests}</Chip> : <span className="text-xs text-muted-foreground md:text-sm">нет</span>}
        <span className="text-xs text-muted-foreground md:hidden"> ждёт вас</span>
      </span>
      <span data-testid="project-docs" className="min-w-0">
        {c.segments ? (
          <TaskBar segments={c.segments} total={c.openTasks} />
        ) : (
          <span className="text-xs text-muted-foreground">{c.id ? 'документов по стандарту нет' : ''}</span>
        )}
      </span>
      <StandardCell standard={c.standard} />
      <span className={cn('text-xs md:text-sm', c.broken ? 'text-destructive' : 'text-muted-foreground')}>{c.broken ? 'красный' : 'в порядке'}</span>
      <span className="text-xs tabular-nums text-muted-foreground md:text-sm">
        {c.sessions}
        {c.sessionsWorking > 0 && ` (${c.sessionsWorking} работает)`} · {c.prs} PR
      </span>
      <span className="text-xs text-muted-foreground md:text-sm">{c.lastActivityMin === null ? 'нет' : `${duration(c.lastActivityMin)} назад`}</span>
    </>
  );
  const grid =
    'grid grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 text-sm md:grid-cols-[minmax(9rem,1.2fr)_5.5rem_minmax(11rem,2fr)_7.5rem_6rem_7rem_6rem] [&>*:first-child]:col-span-2 md:[&>*:first-child]:col-span-1 [&>*:nth-child(3)]:col-span-2 md:[&>*:nth-child(3)]:col-span-1';
  return (
    <li data-testid="project-row">
      {c.id ? (
        <Link href={`/projects/${encodeURIComponent(c.id)}`} className={cn(grid, 'hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none')}>
          {cells}
        </Link>
      ) : (
        <div className={grid}>{cells}</div>
      )}
    </li>
  );
}

function StandardCell({ standard: s }: { standard: ProjectCard['standard'] }) {
  if (!s) return <span />;
  if (s.state === 'unknown') return <span className="text-xs text-muted-foreground md:text-sm">стандарт: ~?</span>;
  return (
    <span data-testid="project-standard" className={cn('text-xs md:text-sm', s.state === 'ok' ? 'text-success' : 'text-warning')}>
      {s.state === 'ok' ? 'соблюдается' : plural(s.issues, ['замечание', 'замечания', 'замечаний'])}
    </span>
  );
}

const SEGMENTS: { key: keyof TaskSegments; label: string; tone: string }[] = [
  { key: 'needsOwner', label: 'ждут вас', tone: 'bg-warning' },
  { key: 'inProgress', label: 'в работе', tone: 'bg-primary' },
  { key: 'ready', label: 'готовы', tone: 'bg-success' },
  { key: 'ideas', label: 'идеи', tone: 'bg-muted-foreground/40' },
  { key: 'other', label: 'заблокированы', tone: 'bg-border' },
];

function TaskBar({ segments, total }: { segments: TaskSegments; total: number }) {
  if (total === 0) return <span className="text-xs text-muted-foreground">открытых задач нет</span>;
  const parts = SEGMENTS.filter((s) => segments[s.key] > 0);
  return (
    <span className="flex flex-col gap-1">
      <span className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {parts.map((s) => (
          <span key={s.key} className={cn('h-full first:rounded-l-full last:rounded-r-full', s.tone)} style={{ flexGrow: segments[s.key] }} />
        ))}
      </span>
      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{plural(total, ['задача', 'задачи', 'задач'])}</span>
        {parts.map((s) => (
          <span key={s.key}>
            {s.label} {segments[s.key]}
          </span>
        ))}
      </span>
    </span>
  );
}

const CHECKS: Record<string, { text: string; tone: string }> = {
  success: { text: 'CI зелёный', tone: 'text-success' },
  failure: { text: 'CI упал', tone: 'text-destructive' },
  pending: { text: 'CI идёт', tone: 'text-muted-foreground' },
  none: { text: 'без проверок', tone: 'text-muted-foreground' },
};

const CONCLUSION: Record<string, string> = {
  success: 'прошёл',
  failure: 'упал',
  cancelled: 'отменён',
  timed_out: 'не уложился во время',
  skipped: 'пропущен',
};

const STATE: Record<string, string> = {
  needs_owner: 'ждёт владельца',
  working: 'работает',
  done: 'готово',
  unknown: 'без статуса',
};

/** The project's sessions, open PRs and recent builds. */
export function ProjectBody({ project: p }: { project: ProjectView }) {
  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      {p.sessions.length > 0 && (
        <ul className="space-y-1.5">
          {p.sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-baseline gap-x-2">
              {s.url ? (
                <a href={s.url} target="_blank" rel="noreferrer" className={link}>
                  {s.title ?? 'сессия'}
                </a>
              ) : (
                <span>{s.title ?? 'локальная сессия'}</span>
              )}
              <span className={`text-xs ${s.state === 'needs_owner' ? 'font-medium text-foreground' : 'text-muted-foreground'}`}>
                {s.state === 'working' && !s.working ? 'молчит' : STATE[s.state]}
                {s.stateText ? `: ${s.stateText}` : ''} · {duration(s.ageMin)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.prs.length > 0 && (
        <ul className="space-y-1.5">
          {p.prs.map((pr) => {
            const c = CHECKS[pr.checks] ?? { text: pr.checks, tone: 'text-muted-foreground' };
            return (
              <li key={`${pr.repo}#${pr.number}`} className="flex flex-wrap items-baseline gap-x-2">
                <a href={pr.url} target="_blank" rel="noreferrer" className={link}>
                  #{pr.number} {pr.title}
                </a>
                <span className="text-xs text-muted-foreground">
                  <span className={c.tone}>{c.text}</span>
                  {pr.draft && ' · черновик'}
                  {pr.mergeable === false && <span className="text-destructive"> · конфликт</span>} · ведёт: {pr.ledBy === 'session' ? 'сессия' : 'никто'} ·{' '}
                  {duration(pr.ageMin)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {p.runs.length > 0 && (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {p.runs.map((r) => (
            <li key={r.id} className="flex flex-wrap gap-x-2">
              <a href={r.url} target="_blank" rel="noreferrer" className={link}>
                {r.workflow}
              </a>
              <span className="break-all">{r.branch}</span>
              <span className={r.conclusion === 'failure' || r.conclusion === 'timed_out' ? 'text-destructive' : r.conclusion === 'success' ? 'text-success' : undefined}>
                {r.status === 'completed' ? (CONCLUSION[r.conclusion ?? ''] ?? r.conclusion ?? 'завершён') : r.status === 'in_progress' ? 'идёт' : 'в очереди'}
              </span>
              <span>{duration(r.ageMin)} назад</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
