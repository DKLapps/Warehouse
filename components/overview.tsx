'use client';

import { CaptureButton } from './capture';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatMoney, type ProductMetrics } from '@/lib/domain/metrics';
import type { AppRatings } from '@/lib/domain/ratings';
import type { ItemKind } from '@/lib/domain/attention';
import { buildInbox, projectCards, projectProducts, type BoardResponse, type InboxRow, type InboxTab, type ProjectCard, type ProjectProduct } from '@/lib/domain/overview';
import { cn } from '@/lib/utils';
import { useBoardData, useWide } from './board-data';
import { days, duration, plainText, plural, stageLabel, taskLabel, typeLabel } from './format';
import { Milestone } from './backlog';
import { StandardCell, TaskBar } from './projects';
import { ReleaseLine } from './releases';
import { Chip, EmptyRow, Notice, Page, SmallButton, link } from './page';
import { buttonVariants } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';

export function Overview() {
  const { board, offline, error } = useBoardData();
  return (
    <Page
      title="Обзор"
      wide
      aside={
        <>
          <a href="/week" className={link} data-testid="week-link">
            Итоги недели
          </a>
          <a href="/feedback" className={link} data-testid="feedback-link">
            Отзывы
          </a>
          <CaptureButton />
        </>
      }
    >
      {error && (
        <Notice role="alert" tone="error">
          {error}
        </Notice>
      )}
      {board?.warnings.map((w) => (
        <Notice key={w}>{w}</Notice>
      ))}
      {!board && !offline && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-64 w-full rounded-xl" />
        </>
      )}
      {board && (
        <>
          <Inbox board={board} limit={6} />
          <ProjectGrid board={board} />
        </>
      )}
    </Page>
  );
}

/**
 * The week's business numbers and reviews per project, from the pages that already serve them:
 * /api/metrics?days=7 and /api/feedback. Either may fail; the cards then show what they have.
 */
function useProducts(): Record<string, ProjectProduct> | null {
  const [products, setProducts] = useState<Record<string, ProjectProduct> | null>(null);
  useEffect(() => {
    let alive = true;
    const get = async <T,>(url: string): Promise<T | null> => {
      // A lapsed sign-in is the board's to notice: these numbers only decorate the cards.
      const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
      return res?.ok ? ((await res.json()) as T) : null;
    };
    void Promise.all([
      get<{ products: ProductMetrics[] }>('/api/metrics?days=7'),
      get<{ reviews: { projectId: string | null; status: string }[]; ratings?: { apps: AppRatings[] } }>('/api/feedback'),
    ]).then(([m, f]) => {
      if (alive) setProducts(projectProducts(m?.products ?? null, f?.ratings?.apps ?? [], f?.reviews ?? []));
    });
    return () => {
      alive = false;
    };
  }, []);
  return products;
}

const rating = (n: number) => n.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function Business({ product: p }: { product: ProjectProduct | undefined }) {
  if (!p) return null;
  const parts: React.ReactNode[] = [];
  if (p.installs?.value != null) {
    const ch = p.installs.change;
    parts.push(
      <span key="i">
        {plural(p.installs.value, ['установка', 'установки', 'установок'])}
        {typeof ch === 'number' && ch !== 0 && (
          <span className={cn('ml-1 tabular-nums', ch > 0 ? 'text-success' : 'text-destructive')}>
            {ch > 0 ? '↑' : '↓'}
            {Math.round(Math.abs(ch) * 100)}%
          </span>
        )}
      </span>,
    );
  }
  if (p.revenue && p.revenue.amount !== 0) parts.push(<span key="r">выручка {formatMoney(p.revenue)}</span>);
  if (p.adSpend && p.adSpend.amount !== 0) parts.push(<span key="a">реклама {formatMoney(p.adSpend)}</span>);
  const reviews: React.ReactNode[] = [];
  if (p.rating) reviews.push(<span key="s">★ {rating(p.rating.average)} · {plural(p.rating.count, ['оценка', 'оценки', 'оценок'])}</span>);
  if (p.newReviews > 0) reviews.push(<span key="n" className="font-medium text-foreground">{plural(p.newReviews, ['новый отзыв', 'новых отзыва', 'новых отзывов'])}</span>);
  if (parts.length === 0 && reviews.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 text-sm" data-testid="project-business">
      {parts.length > 0 && (
        <p className="flex flex-wrap gap-x-2">
          <span className="text-muted-foreground">7 дней:</span>
          {parts.map((x, i) => (
            <span key={i}>
              {i > 0 && <span className="mr-2 text-muted-foreground">·</span>}
              {x}
            </span>
          ))}
        </p>
      )}
      {reviews.length > 0 && (
        <p className="flex flex-wrap gap-x-2 text-muted-foreground">
          {reviews.map((x, i) => (
            <span key={i}>
              {i > 0 && <span className="mr-2">·</span>}
              {x}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function ProjectTile({ card: c, product }: { card: ProjectCard; product: ProjectProduct | undefined }) {
  return (
    <Link href={`/projects/${encodeURIComponent(c.id)}`} className="rounded-xl focus-visible:outline-2 focus-visible:outline-ring" data-testid="project-card">
      <Card size="sm" className="h-full transition-colors hover:bg-muted/50">
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="flex items-baseline gap-2">
                <span className="truncate font-medium">{c.name}</span>
                {c.stage && <span className="text-xs text-muted-foreground">{stageLabel(c.stage)}</span>}
              </p>
              <Milestone next={c.next} compact />
            </div>
            {c.requests > 0 && <Chip tone="strong">{plural(c.requests, ['просьба', 'просьбы', 'просьб'])}</Chip>}
          </div>
          {c.releases.length > 0 && <ReleaseLine rows={c.releases} />}
          <Business product={product} />
          <div className="mt-auto flex flex-col gap-2">
            {c.segments ? <TaskBar segments={c.segments} total={c.openTasks} /> : <span className="text-xs text-muted-foreground">документов по стандарту нет</span>}
            {c.standard && (
              <span className="text-xs">
                <span className="text-muted-foreground">Стандарт: </span>
                <StandardCell standard={c.standard} />
              </span>
            )}
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

/** A card per project: its apps, the week in numbers, reviews, tasks and the standard. */
function ProjectGrid({ board }: { board: BoardResponse }) {
  const cards = projectCards(board);
  const products = useProducts();
  if (cards.length === 0) return null;
  return (
    <section aria-labelledby="projects-title" className="flex flex-col gap-3">
      <h2 id="projects-title" className="text-sm font-medium">
        Проекты
      </h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <ProjectTile key={c.id} card={c} product={products?.[c.id]} />
        ))}
      </div>
    </section>
  );
}

const TABS: { id: 'all' | InboxTab; label: string }[] = [
  { id: 'all', label: 'Все' },
  { id: 'product', label: 'Выпуски и отзывы' },
  { id: 'tasks', label: 'Задачи и стандарт' },
];

/**
 * What needs the owner, all projects or one (`project`, by its name). With `limit` it shows
 * that many rows and a button for the rest, so a long list does not push the rest of the page away.
 */
export function Inbox({ board, project, limit }: { board: BoardResponse; project?: string; limit?: number }) {
  const rows = useMemo(() => {
    const all = buildInbox(board, new Date(board.generatedAt));
    return project === undefined ? all : all.filter((r) => r.project === project);
  }, [board, project]);
  const [tab, setTab] = useState<'all' | InboxTab>('all');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const matching = tab === 'all' ? rows : rows.filter((r) => r.tab === tab);
  const cut = limit !== undefined && !expanded && matching.length > limit;
  const shown = cut ? matching.slice(0, limit) : matching;
  // Looked up afresh on every load: the panel shows the item as it is now, and closes when it is gone.
  const open = openKey ? (rows.find((r) => r.key === openKey) ?? null) : null;
  const waiting = rows.filter((r) => r.level !== 'note').length;

  return (
    <section id="inbox" aria-labelledby="inbox-title">
      <Card size="sm" className="gap-0 py-0">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-4 py-3">
          <h2 id="inbox-title" className="flex items-center gap-2 text-sm font-medium">
            Нужно от вас
            <Chip tone={waiting > 0 ? 'strong' : 'plain'}>{waiting}</Chip>
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            {board.snoozed > 0 && project === undefined && <span className="text-xs text-muted-foreground">отложено: {board.snoozed}</span>}
            <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
              <TabsList aria-label="Что показать">
                {TABS.map((t) => {
                  const n = t.id === 'all' ? rows.length : rows.filter((r) => r.tab === t.id).length;
                  return (
                    <TabsTrigger key={t.id} value={t.id} className="px-2 text-xs">
                      {t.label}
                      {n > 0 && <span className="tabular-nums text-muted-foreground">{n}</span>}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </div>
        </div>
        {shown.length === 0 ? (
          <EmptyRow>{rows.length === 0 ? 'Сейчас от вас ничего не нужно.' : 'Здесь пусто.'}</EmptyRow>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((r) => (
              <InboxItem key={r.key} row={r} onOpen={() => setOpenKey(r.key)} hideProject={project !== undefined} />
            ))}
          </ul>
        )}
        {limit !== undefined && matching.length > limit && (
          <div className="border-t px-4 py-2">
            <SmallButton variant="ghost" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
              {expanded ? 'Свернуть' : `Показать все: ${matching.length}`}
            </SmallButton>
          </div>
        )}
      </Card>
      <Detail board={board} row={open} onClose={() => setOpenKey(null)} />
    </section>
  );
}

const ageText = (row: InboxRow): string =>
  row.ageMin !== null ? duration(row.ageMin) : row.ageDays !== null ? days(row.ageDays) : '';

function InboxItem({ row, onOpen, hideProject }: { row: InboxRow; onOpen: () => void; hideProject?: boolean }) {
  return (
    <li data-testid={row.task ? 'owner-task' : 'attention-row'} className={row.level === 'note' ? 'opacity-70' : undefined}>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          'grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none',
          hideProject ? 'md:grid-cols-[1fr_8rem_5.5rem_1rem]' : 'md:grid-cols-[8rem_1fr_8rem_5.5rem_1rem]',
        )}
      >
        <span className={cn('col-span-2 flex items-center gap-2 md:col-span-1', hideProject && 'md:hidden')}>
          {!hideProject && <Chip>{row.project}</Chip>}
          <span className="text-xs text-muted-foreground md:hidden">
            {row.kind}
            {ageText(row) && ` · ${ageText(row)}`}
          </span>
        </span>
        <span className="min-w-0 text-sm">
          {row.item?.fresh && (
            <span title="ещё не отправлено в Telegram" className="mr-1 font-medium">
              ●
            </span>
          )}
          <span className="break-words">{row.title}</span>
          {row.sub && <span className="mt-0.5 block text-xs text-muted-foreground">{row.sub}</span>}
        </span>
        <span className="hidden md:block">
          <Chip tone={row.level === 'request' ? 'strong' : 'plain'}>{row.kind}</Chip>
        </span>
        <span className="hidden text-xs tabular-nums text-muted-foreground md:block">{ageText(row)}</span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn('text-sm font-medium', tone)}>{value}</p>
    </div>
  );
}

function Detail({ board, row, onClose }: { board: BoardResponse; row: InboxRow | null; onClose: () => void }) {
  const wide = useWide();
  // Focus lands on the top of the panel, so a long panel opens at its title, not scrolled to a button.
  const top = useRef<HTMLDivElement>(null);
  return (
    <Sheet open={row !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        initialFocus={top}
        side={wide ? 'right' : 'bottom'}
        data-testid="detail"
        className={cn('gap-0 overflow-y-auto', wide ? 'w-full sm:max-w-md' : 'max-h-[85dvh] rounded-t-xl')}
      >
        <div ref={top} tabIndex={-1} className="outline-none" />
        {row?.item && <ItemDetail board={board} row={row} onDone={onClose} />}
        {row?.task && <TaskDetail row={row} />}
      </SheetContent>
    </Sheet>
  );
}

function DetailHead({ row, description }: { row: InboxRow; description: string }) {
  return (
    <SheetHeader className="gap-2 pr-12">
      <div className="flex flex-wrap gap-1.5">
        <Chip>{row.project}</Chip>
        <Chip tone={row.level === 'request' ? 'strong' : 'plain'}>{row.kind}</Chip>
      </div>
      <SheetTitle className="break-words">{row.title}</SheetTitle>
      <SheetDescription>{description}</SheetDescription>
    </SheetHeader>
  );
}

/** The watchdog's notes: what they mean and where the owner goes to act on them. */
const WATCH_HINT: Partial<Record<ItemKind, { text: string; label: string; href: (projectId: string | null) => string }>> = {
  task_stalled: {
    text: 'Задача «в работе», но её файл и её PR неделю не менялись: сессия могла бросить её молча.',
    label: 'Открыть проект',
    href: (id) => (id ? `/projects/${id}` : '/backlog'),
  },
  audit_due: { text: 'Аудит по гайдлайнам проводят раз в месяц: он находит то, что не видит линт.', label: 'Провести аудит', href: () => '/projects' },
  review_low: { text: 'Новый отзыв в App Store на одну или две звезды.', label: 'Открыть отзывы', href: () => '/feedback' },
  standard_issues: { text: 'Проверки стандарта нашли замечания: что не так и как поправить — на странице проекта.', label: 'Что не так', href: (id) => (id ? `/projects/${id}` : '/projects') },
};

function ItemDetail({ board, row, onDone }: { board: BoardResponse; row: InboxRow; onDone: () => void }) {
  const { act } = useBoardData();
  const item = row.item!;
  const project = board.projects.find((p) => p.name === item.project) ?? null;
  const run = async (body: unknown) => {
    onDone();
    await act(`/api/items/${item.id}`, body);
  };
  const facts = [
    { label: 'Ждёт', value: duration(item.ageMin) },
    { label: 'Telegram', value: item.fresh ? 'ещё не отправлено' : 'отправлено' },
  ];
  const hint = WATCH_HINT[item.kind];

  return (
    <>
      <DetailHead
        row={row}
        description={hint ? hint.text : item.level === 'note' ? 'Заметка: сервис разобрался сам, это для сведения.' : 'Нужно ваше решение или действие.'}
      />
      <div className="flex flex-col gap-5 px-4 pb-4">
        <div className="grid grid-cols-2 gap-2">
          {facts.map((f) => (
            <Fact key={f.label} {...f} />
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {hint && (
            <a href={hint.href(project?.id ?? null)} className={buttonVariants({ variant: item.prUrl ? 'outline' : 'default', size: 'sm' })} data-testid="watch-link">
              {hint.label}
            </a>
          )}
          {item.prUrl && (
            <a href={item.prUrl} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'default', size: 'sm' })}>
              Открыть PR
            </a>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <span className="text-xs text-muted-foreground">Отложить:</span>
          <SmallButton onClick={() => run({ action: 'snooze', until: 'tomorrow' })}>до завтра</SmallButton>
          <SmallButton onClick={() => run({ action: 'snooze', until: 'week' })}>на неделю</SmallButton>
          <SmallButton className="ml-auto" onClick={() => run({ action: 'dismiss' })}>
            закрыть
          </SmallButton>
        </div>
        <p className="text-xs text-muted-foreground">«Закрыть» убирает пункт; если причина останется, он вернётся с новым текстом.</p>
      </div>
    </>
  );
}

function TaskDetail({ row }: { row: InboxRow }) {
  const t = row.task!;
  return (
    <>
      <DetailHead row={row} description={`Задача из docs/backlog: ${taskLabel(t)}.`} />
      <div className="flex flex-col gap-5 px-4 pb-4">
        <div className="grid grid-cols-3 gap-2">
          <Fact label="Приоритет" value={t.priority === 1 ? 'срочно' : t.priority === 2 ? 'обычно' : t.priority === 3 ? 'когда-нибудь' : '—'} tone={t.priority === 1 ? 'text-destructive' : undefined} />
          <Fact label="Размер" value={t.size ?? '—'} />
          <Fact label="Тип" value={typeLabel(t.type) || '—'} />
        </div>
        {t.needsOwner && (
          <div className="rounded-lg border border-warning/40 px-3 py-2 text-sm">
            <p className="text-xs text-warning">Нужно от вас</p>
            <p>{t.needsOwner}</p>
          </div>
        )}
        {t.body && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{plainText(t.body)}</p>}
        <p className="text-xs text-muted-foreground">
          {t.updated && `обновлена ${t.updated}`}
          {t.plan && ` · план ${t.plan}`}
        </p>
        <div className="flex flex-wrap gap-2">
          <a href={t.url} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'default', size: 'sm' })}>
              Открыть задачу
            </a>
          {t.pr !== null && (
            <a href={`https://github.com/${t.repo}/pull/${t.pr}`} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              PR #{t.pr}
            </a>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Задача уйдёт отсюда, когда в её файле снимут «needs-owner».</p>
      </div>
    </>
  );
}
