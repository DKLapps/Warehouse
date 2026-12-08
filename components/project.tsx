'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { projectCards } from '@/lib/domain/overview';
import { PassportCard, ProjectDocs, useBacklog } from './backlog';
import { useBoardData } from './board-data';
import { stageLabel } from './format';
import { Inbox } from './overview';
import { ProjectBody } from './projects';
import { Chip, EmptyRow, Page, Section, link } from './page';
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
      {docs && <ProjectDocs projects={[docs]} project={docs} />}
      {live && live.sessions.length + live.prs.length + live.runs.length > 0 && (
        <Section title="Сессии, PR и сборки">
          <ProjectBody project={live} />
        </Section>
      )}
    </Page>
  );
}
