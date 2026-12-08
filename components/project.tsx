'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CheckCircle2, CircleHelp, XCircle } from 'lucide-react';
import { projectCards } from '@/lib/domain/overview';
import { standardPrompt, type StandardReport } from '@/lib/domain/standard';
import { cn } from '@/lib/utils';
import { PassportCard, ProjectDocs, useBacklog } from './backlog';
import { useBoardData } from './board-data';
import { stageLabel } from './format';
import { HandOffText, useHandOff } from './hand-off';
import { Inbox } from './overview';
import { ProjectBody } from './projects';
import { ReleasesSection } from './releases';
import { Chip, EmptyRow, Page, Section, SmallButton, link } from './page';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

/**
 * One project on one page: its passport, what waits for the owner there, its tasks, plans and
 * decisions, and its sessions, PRs and builds. The sidebar and the projects table open it.
 */
export function ProjectPage() {
  const { id: raw } = useParams<{ id: string }>();
  const id = decodeURIComponent(raw);
  const { board, offline } = useBoardData();
  const { view } = useBacklog();
  const live = board?.projects.find((p) => p.id === id) ?? null;
  const docs = view?.projects.find((p) => p.id === id) ?? null;
  const card = board ? (projectCards(board).find((c) => c.id === id) ?? null) : null;
  const title = docs?.passport?.title ?? live?.name ?? docs?.name ?? 'Проект';
  const missing = board && view && !live && !docs;
  const report = board?.standard?.byProject[id] ?? null;

  return (
    <Page
      title={title}
      wide
      aside={
        <>
          {!docs && card?.stage && <Chip tone="plain">{stageLabel(card.stage)}</Chip>}
          {card?.broken && <span className="text-destructive">CI красный</span>}
          <Link href="/projects" className={link}>
            все проекты
          </Link>
        </>
      }
    >
      {!board && !offline && <Skeleton className="h-40 w-full rounded-xl" />}
      {missing && (
        <Card>
          <EmptyRow>Такого проекта нет.</EmptyRow>
        </Card>
      )}
      {docs && <PassportCard project={docs} />}
      {board && live && <Inbox board={board} project={live.name} />}
      {card && <ReleasesSection rows={card.releases} />}
      {report && <StandardSection report={report} project={live?.name ?? title} repos={docs?.repos ?? report.checks.map((c) => c.repo).filter((r): r is string => !!r)} />}
      {docs && <ProjectDocs projects={[docs]} project={docs} />}
      {live && live.sessions.length + live.prs.length + live.runs.length > 0 && (
        <Section title="Сессии, PR и сборки">
          <ProjectBody project={live} />
        </Section>
      )}
    </Page>
  );
}

const STATE_TEXT: Record<StandardReport['state'], string> = {
  ok: 'соблюдается',
  issues: 'есть замечания',
  unknown: 'ещё не проверен',
};

/**
 * How the project keeps to the standard: the service's checks with what to do about each that
 * fails, the departures audit tasks recorded, and a hand-off of all of it to a Claude session.
 */
function StandardSection({ report: r, project, repos }: { report: StandardReport; project: string; repos: string[] }) {
  const { notice, handOff } = useHandOff();
  const many = new Set(r.checks.map((c) => c.repo).filter(Boolean)).size > 1;
  return (
    <section data-testid="standard">
      <Section
        title="Стандарт"
        aside={<span className={cn(r.state === 'ok' && 'text-success', r.state === 'issues' && 'text-warning')}>{STATE_TEXT[r.state]}</span>}
      >
        <ul className="divide-y divide-border text-sm">
          {r.checks.map((c) => (
            <li key={`${c.id}-${c.repo ?? ''}`} className="flex gap-2.5 px-3 py-2.5" data-testid="standard-check">
              {c.ok === true ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="в порядке" />
              ) : c.ok === false ? (
                <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="не выполнено" />
              ) : (
                <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="неизвестно" />
              )}
              <span className="min-w-0">
                {c.label}
                {many && c.repo && <span className="text-xs text-muted-foreground"> · {c.repo}</span>}
                {(c.fix || c.url) && (
                  <span className={cn('block text-xs', c.ok === false ? 'text-foreground' : 'text-muted-foreground')}>
                    {c.fix}
                    {c.url && (
                      <>
                        {c.fix && ' · '}
                        <a href={c.url} target="_blank" rel="noreferrer" className={link}>
                          прогон
                        </a>
                      </>
                    )}
                  </span>
                )}
              </span>
            </li>
          ))}
          {r.deviations.length > 0 && (
            <li className="px-3 py-2.5" data-testid="standard-deviations">
              <p className="flex items-center gap-2.5">
                <XCircle className="size-4 shrink-0 text-destructive" aria-hidden />
                Отступления от правил, записанные задачами
              </p>
              <ul className="mt-1.5 space-y-1 pl-6.5 text-xs">
                {r.deviations.map((d) => (
                  <li key={`${d.repo}/${d.id}`}>
                    <a href={d.url} target="_blank" rel="noreferrer" className={link}>
                      {d.title}
                    </a>
                    <span className="text-muted-foreground"> · {d.rules.join(', ')}</span>
                  </li>
                ))}
              </ul>
            </li>
          )}
          {r.state === 'issues' && (
            <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
              <SmallButton onClick={() => handOff(standardPrompt(project, repos, r))}>Поручить Claude</SmallButton>
              <span className="text-xs text-muted-foreground">задание: исправить всё, что выше, по стандарту, до PR с зелёным CI</span>
            </li>
          )}
        </ul>
        {notice && <HandOffText notice={notice} testid="standard-notice" className="border-t px-3 py-2 text-sm text-muted-foreground" />}
      </Section>
    </section>
  );
}
