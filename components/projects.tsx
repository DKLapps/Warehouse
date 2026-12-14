'use client';

import { CaptureButton } from './capture';
import Link from 'next/link';
import { projectCards, type ProjectCard, type TaskSegments } from '@/lib/domain/overview';
import { cn } from '@/lib/utils';
import { useBoardData } from './board-data';
import { Milestone } from './backlog';
import { ReleaseLine } from './releases';
import { plural, stageLabel } from './format';
import { AUDIT_PROMPT } from '@/lib/domain/standard';
import { HandOffText, useHandOff } from './hand-off';
import { Chip, EmptyRow, Notice, Page, ProjectsViews, SmallButton } from './page';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

/**
 * All projects side by side, a row each: what needs the owner, the apps, the tasks and the
 * standard. A row opens the project's own page; the sidebar lists the same pages.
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
            <CaptureButton />
          </>
        )
      }
    >
      <ProjectsViews current="projects" />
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
            className="hidden border-b px-4 py-2 text-xs text-muted-foreground md:grid md:grid-cols-[minmax(9rem,1.2fr)_6rem_minmax(11rem,2fr)_8rem] md:gap-4"
          >
            <span>Проект</span>
            <span>Нужно от вас</span>
            <span>Задачи</span>
            <span>Стандарт</span>
          </div>
          <ul className="divide-y divide-border">
            {cards.map((c) => (
              <ProjectRow key={c.id} card={c} />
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
        <span className="text-xs text-muted-foreground md:hidden"> нужно от вас</span>
      </span>
      <span data-testid="project-docs" className="min-w-0">
        {c.segments ? (
          <TaskBar segments={c.segments} total={c.openTasks} />
        ) : (
          <span className="text-xs text-muted-foreground">документов по стандарту нет</span>
        )}
      </span>
      <StandardCell standard={c.standard} />
    </>
  );
  const grid =
    'grid grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 text-sm md:grid-cols-[minmax(9rem,1.2fr)_6rem_minmax(11rem,2fr)_8rem] [&>*:first-child]:col-span-2 md:[&>*:first-child]:col-span-1 [&>*:nth-child(3)]:col-span-2 md:[&>*:nth-child(3)]:col-span-1';
  return (
    <li data-testid="project-row">
      <Link href={`/projects/${encodeURIComponent(c.id)}`} className={cn(grid, 'hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none')}>
        {cells}
      </Link>
    </li>
  );
}

export function StandardCell({ standard: s }: { standard: ProjectCard['standard'] }) {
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

export function TaskBar({ segments, total }: { segments: TaskSegments; total: number }) {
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
