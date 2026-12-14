'use client';

import { CaptureButton } from './capture';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { daysTo, type BacklogView, type DecisionRow, type PlanRow, type ProjectBacklog, type TaskRow } from '@/lib/domain/backlog';
import { duration, planLabel, plural, stageLabel, taskLabel, typeLabel } from './format';
import { Chip, EmptyRow, Page, Pill, Section, link, ProjectsViews } from './page';
import { Card, CardContent } from './ui/card';
import { Skeleton } from './ui/skeleton';

/** A tab shown again after this long reads the docs again; otherwise a page reads them once. */
const STALE_MS = 10 * 60_000;
type View = BacklogView & { syncedAt: string | null };
type Filter = 'open' | 'owner' | 'in-progress' | 'ready' | 'idea';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'open', label: 'Все' },
  { id: 'owner', label: 'Ждут вас' },
  { id: 'in-progress', label: 'В работе' },
  { id: 'ready', label: 'Готовы' },
  { id: 'idea', label: 'Идеи' },
];

const matches = (t: TaskRow, f: Filter) =>
  f === 'open' || (f === 'owner' ? !!t.needsOwner : !t.needsOwner && t.status === f);

/**
 * The projects' docs as `/api/backlog` gives them: read when the page opens, and again when the
 * owner comes back to a tab left for a while. No polling: every read wakes the database.
 */
export function useBacklog() {
  const router = useRouter();
  const [view, setView] = useState<View | null>(null);
  const [offline, setOffline] = useState(false);
  const alive = useRef(true);
  const loadedAt = useRef(0);

  const load = useCallback(async () => {
    loadedAt.current = Date.now();
    try {
      const res = await fetch('/api/backlog', { cache: 'no-store' });
      if (res.status === 401) {
        router.replace('/login');
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as View;
      if (alive.current) {
        setView(data);
        setOffline(false);
      }
    } catch {
      if (alive.current) setOffline(true);
    }
  }, [router]);

  useEffect(() => {
    alive.current = true;
    const first = setTimeout(load, 0);
    const onVisible = () => document.visibilityState === 'visible' && Date.now() - loadedAt.current > STALE_MS && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      clearTimeout(first);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  return { view, offline, reload: load };
}

/**
 * The chosen project lives in the address, so a link opens it. Read from the router on every
 * render: a link within the site changes the address without opening the page anew.
 */
function useProjectParam(): [string | null, (id: string | null) => void] {
  const params = useSearchParams();
  const path = usePathname();
  const router = useRouter();
  const choose = useCallback(
    (id: string | null) => router.replace(id ? `${path}?project=${encodeURIComponent(id)}` : path, { scroll: false }),
    [router, path],
  );
  return [params.get('project'), choose];
}

export function Backlog() {
  const { view, offline } = useBacklog();
  const [projectId, chooseProject] = useProjectParam();

  const project = view?.projects.find((p) => p.id === projectId) ?? null;
  const read = view?.syncedAt
    ? `прочитано ${duration(Math.max(0, Math.round((Date.parse(view.generatedAt) - Date.parse(view.syncedAt)) / 60_000)))} назад`
    : 'репозитории ещё не прочитаны';

  return (
    <Page
      title="Задачи и планы"
      aside={
        <>
          <span className={offline ? 'text-destructive' : undefined}>{offline ? 'нет связи' : view ? read : 'загрузка…'}</span>
          <CaptureButton />
        </>
      }
    >
      <ProjectsViews current="tasks" />
      {!view && !offline && <Skeleton className="h-40 w-full rounded-xl" />}
      {view && (
        <>
          <nav aria-label="Проект" className="flex flex-wrap gap-1.5">
            <Pill active={!project} onClick={() => chooseProject(null)}>
              Все проекты
            </Pill>
            {view.projects.map((p) => (
              <Pill key={p.id} active={project?.id === p.id} onClick={() => chooseProject(p.id)}>
                {p.name}
                {p.counts.needsOwner > 0 && <span className="opacity-70"> · {p.counts.needsOwner}</span>}
              </Pill>
            ))}
          </nav>

          {view.projects.length === 0 && (
            <p className="rounded-xl border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
              Пока пусто: сервис читает <code>docs/</code> репозиториев после пуша в основную ветку и раз в полчаса.
            </p>
          )}

          {project && <PassportCard project={project} />}


          {view.projects.length > 0 && <ProjectDocs projects={view.projects} project={project} />}
        </>
      )}
    </Page>
  );
}

/**
 * Tasks with their filters, then the plans and decisions: of one project, or the tasks of all of
 * them when `project` is null.
 */
export function ProjectDocs({ projects, project }: { projects: ProjectBacklog[]; project: ProjectBacklog | null }) {
  const [filter, setFilter] = useState<Filter>('open');
  const tasks = (project ? project.tasks : projects.flatMap((p) => p.tasks)).filter((t) => matches(t, filter));
  return (
    <>
      <Section
        title="Задачи"
        aside={
          <span className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <Pill key={f.id} small active={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </Pill>
            ))}
          </span>
        }
      >
        {tasks.length === 0 ? (
          <EmptyRow>Таких задач нет.</EmptyRow>
        ) : (
          <ul className="divide-y divide-border">
            {tasks.map((t) => (
              <TaskItem key={`${t.repo}/${t.id}`} task={t} showProject={!project} />
            ))}
          </ul>
        )}
      </Section>
      {project && project.plans.length > 0 && (
        <Section title="Планы в работе">
          <ul className="divide-y divide-border">
            {project.plans.map((p) => (
              <PlanItem key={p.id} plan={p} />
            ))}
          </ul>
        </Section>
      )}

      {project && project.decisions.length > 0 && (
        <Section title="Решения" aside={plural(project.decisions.length, ['решение', 'решения', 'решений'])}>
          <ul className="divide-y divide-border">
            {project.decisions.map((d) => (
              <DecisionItem key={d.id} decision={d} />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** The project's next milestone: what it is, when, and how far off; red once the date has passed. */
export function Milestone({ next, compact }: { next: { title: string; date: string | null } | null; compact?: boolean }) {
  const [now] = useState(() => new Date());
  if (!next) return null;
  const left = daysTo(next.date, now);
  const when = next.date
    ? new Date(`${next.date}T00:00:00Z`).toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'short' })
    : null;
  const tone = left === null ? 'text-muted-foreground' : left < 0 ? 'text-destructive' : left <= 7 ? 'text-warning' : 'text-muted-foreground';
  const how = left === null ? null : left < 0 ? `просрочена на ${-left} дн` : left === 0 ? 'сегодня' : `через ${left} дн`;
  return (
    <span className={compact ? 'block truncate text-xs' : 'text-sm'} data-testid="milestone">
      {!compact && <span className="text-muted-foreground">Веха: </span>}
      {compact && <span className="text-muted-foreground">→ </span>}
      {next.title}
      {when && <span className={tone}> · {when}{how && ` (${how})`}</span>}
    </span>
  );
}

export function PassportCard({ project: p }: { project: ProjectBacklog }) {
  const links = Object.entries(p.passport?.links ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string');
  const linkName: Record<string, string> = { store: 'App Store', site: 'сайт' };
  return (
    <Card size="sm" data-testid="passport">
      <CardContent>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-base font-semibold">{p.passport?.title ?? p.name}</h2>
        {p.passport?.stage && <Chip tone="good">{stageLabel(p.passport.stage)}</Chip>}
        <span className="text-xs text-muted-foreground">
          {plural(p.counts.open, ['задача', 'задачи', 'задач'])}
          {p.counts.needsOwner > 0 && <span className="font-medium text-foreground"> · {p.counts.needsOwner} ждёт вас</span>}
          {p.counts.inProgress > 0 && ` · ${p.counts.inProgress} в работе`}
        </span>
      </div>
      {p.passport?.next && (
        <p className="mt-2">
          <Milestone next={p.passport.next} />
        </p>
      )}
      {p.passport ? (
        <p className="mt-2 whitespace-pre-line text-sm">{p.passport.about}</p>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">У проекта нет паспорта (docs/project.md).</p>
      )}
      <p className="mt-2 flex flex-wrap gap-x-3 text-xs">
        {links.map(([key, url]) => (
          <a key={key} href={url} target="_blank" rel="noreferrer" className={link}>
            {linkName[key] ?? key}
          </a>
        ))}
        {p.repos.map((repo) => (
          <a key={repo} href={`https://github.com/${repo}`} target="_blank" rel="noreferrer" className={link}>
            {repo}
          </a>
        ))}
      </p>
      </CardContent>
    </Card>
  );
}

function TaskItem({ task: t, showProject }: { task: TaskRow; showProject: boolean }) {
  const meta = [typeLabel(t.type), t.priority ? `приоритет ${t.priority}` : '', t.size ? `размер ${t.size}` : '', t.updated ?? ''].filter(Boolean);
  return (
    <li data-testid="task-row">
      <details>
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
          <Chip tone={t.needsOwner ? 'strong' : t.status === 'in-progress' ? 'good' : undefined}>{taskLabel(t)}</Chip>
          {showProject && <span className="text-xs text-muted-foreground">{t.project}</span>}
          <span className="min-w-0 basis-full sm:basis-auto sm:flex-1">{t.title}</span>
          {t.needsOwner && <span className="basis-full text-xs font-medium text-foreground">Нужно от вас: {t.needsOwner}</span>}
        </summary>
        <div className="px-3 pb-3 text-sm">
          {meta.length > 0 && <p className="text-xs text-muted-foreground">{meta.join(' · ')}</p>}
          {t.body && <p className="mt-2 whitespace-pre-line break-words">{t.body}</p>}
          <p className="mt-2 flex flex-wrap gap-x-3 text-xs">
            <a href={t.url} target="_blank" rel="noreferrer" className={link}>
              файл в GitHub
            </a>
            {t.pr !== null && (
              <a href={`https://github.com/${t.repo}/pull/${t.pr}`} target="_blank" rel="noreferrer" className={link}>
                PR #{t.pr}
              </a>
            )}
            {t.branch && <span className="break-all text-muted-foreground">{t.branch}</span>}
          </p>
        </div>
      </details>
    </li>
  );
}

function PlanItem({ plan: p }: { plan: PlanRow }) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
      <Chip tone={p.status === 'in-progress' ? 'good' : undefined}>{planLabel(p.status)}</Chip>
      <span className="text-xs text-muted-foreground">
        {p.kind === 'design' ? 'дизайн' : 'план'}
        {p.approved && ` · одобрен ${p.approved}`}
        {p.tasks.length > 0 && ` · ${plural(p.tasks.length, ['задача', 'задачи', 'задач'])}`}
      </span>
      <a href={p.url} target="_blank" rel="noreferrer" className={`min-w-0 basis-full break-words ${link}`}>
        {p.title}
      </a>
    </li>
  );
}

function DecisionItem({ decision: d }: { decision: DecisionRow }) {
  return (
    <li>
      <details>
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
          <span className="shrink-0 text-xs text-muted-foreground">{d.decided ?? ''}</span>
          <span className="min-w-0 flex-1">{d.title}</span>
          {d.by === 'claude' && <span className="text-xs text-muted-foreground">решил Claude</span>}
        </summary>
        <div className="px-3 pb-3 text-sm">
          <p className="whitespace-pre-line break-words">{d.body}</p>
          <p className="mt-2 text-xs">
            <a href={d.url} target="_blank" rel="noreferrer" className={link}>
              файл в GitHub
            </a>
          </p>
        </div>
      </details>
    </li>
  );
}
