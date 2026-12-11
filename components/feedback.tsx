'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { FeedbackResponse } from '@/lib/api/feedback';
import { reviewPrompt, type ReviewStatus } from '@/lib/domain/feedback';
import { plural } from './format';
import { HandOffText, useHandOff } from './hand-off';
import { Chip, EmptyRow, Notice, Page, Pill, Rows, Section, SmallButton } from './page';
import { Skeleton } from './ui/skeleton';

type Row = FeedbackResponse['reviews'][number];

function useFeedback() {
  const router = useRouter();
  const [data, setData] = useState<FeedbackResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    fetch('/api/feedback', { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) return router.replace('/login');
        if (!res.ok) throw new Error(String(res.status));
        setData((await res.json()) as FeedbackResponse);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [router]);
  useEffect(load, [load]);
  return { data, failed, setData };
}

const when = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);

/** The App Store reviews of every app: new first, read or handed on to a session as a task. */
export function Feedback() {
  const { data, failed, setData } = useFeedback();
  const [project, setProject] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { notice, handOff } = useHandOff();

  const mark = async (r: Row, status: ReviewStatus) => {
    // The page shows the change at once; the server is told after.
    setData((d) => (d ? { ...d, reviews: d.reviews.map((x) => (x.id === r.id ? { ...x, status } : x)) } : d));
    try {
      const res = await fetch('/api/feedback/action', { method: 'POST', body: JSON.stringify({ id: r.id, action: status }) });
      setError(res.ok ? null : `Не получилось (${res.status}).`);
    } catch {
      setError('Нет связи с сервером.');
    }
  };

  const toTask = (r: Row) => {
    const p = data?.projects.find((x) => x.id === r.projectId);
    handOff(reviewPrompt({ ...r, createdAt: new Date(r.createdAt) }, p?.name ?? 'без проекта', p?.repos ?? []));
    void mark(r, 'task');
  };

  const nameOf = (id: string | null) => data?.projects.find((p) => p.id === id)?.name ?? 'Без проекта';
  const withReviews = data ? data.projects.filter((p) => data.reviews.some((r) => r.projectId === p.id)) : [];
  const shown = (data?.reviews ?? []).filter((r) => (all || r.status === 'new') && (project === null || r.projectId === project));
  const fresh = data?.reviews.filter((r) => r.status === 'new').length ?? 0;
  const src = data?.source;

  return (
    <Page title="Отзывы" aside={data && <span data-testid="feedback-count">новых: {fresh}</span>}>
      {failed && <Notice tone="error">Не удалось загрузить отзывы. Обновите страницу.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {src && !src.configured && (
        <Notice tone="info">
          Отзывы не читаются: нет ключа App Store Connect. Положите ASC_KEY_ID, ASC_ISSUER_ID и ASC_KEY_P8 в Vercel (docs/setup.md, «Отзывы и выпуски»).
        </Notice>
      )}
      {src?.configured && src.lastErrorAt && (!src.lastOkAt || src.lastErrorAt > src.lastOkAt) && (
        <div data-testid="feedback-source">
          <Notice>Отзывы не прочитаны: {src.note ?? 'ошибка App Store Connect'}</Notice>
        </div>
      )}
      {!data && !failed && <Skeleton className="h-64 w-full rounded-xl" />}
      {data && (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Фильтр">
            <Pill active={!all} onClick={() => setAll(false)}>
              Новые
            </Pill>
            <Pill active={all} onClick={() => setAll(true)}>
              Все
            </Pill>
            {withReviews.length > 1 && (
              <>
                <Pill small active={project === null} onClick={() => setProject(null)}>
                  все проекты
                </Pill>
                {withReviews.map((p) => (
                  <Pill key={p.id} small active={project === p.id} onClick={() => setProject(p.id)}>
                    {p.name}
                  </Pill>
                ))}
              </>
            )}
          </div>
          <Ratings ratings={data.ratings} nameOf={nameOf} />
          {notice && <HandOffText notice={notice} testid="feedback-notice" className="text-sm text-muted-foreground" />}
          <Section title={all ? 'Все отзывы' : 'Новые отзывы'} aside={src?.lastOkAt ? `прочитаны ${when(src.lastOkAt)}` : undefined}>
            {shown.length === 0 ? (
              <EmptyRow>{data.reviews.length === 0 ? 'Отзывов пока нет.' : 'Новых отзывов нет.'}</EmptyRow>
            ) : (
              <Rows>
                {shown.map((r) => (
                  <li key={r.id} className="flex flex-col gap-1.5 px-3 py-3 text-sm" data-testid="review">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className={r.rating <= 2 ? 'text-destructive' : r.rating === 3 ? 'text-warning' : 'text-success'} aria-label={`${r.rating} из 5`}>
                        {stars(r.rating)}
                      </span>
                      <Chip>{nameOf(r.projectId)}</Chip>
                      {r.status !== 'new' && <Chip tone="plain">{r.status === 'task' ? 'в задаче' : 'прочитан'}</Chip>}
                      <span className="text-xs text-muted-foreground">
                        {[r.nickname, r.territory, when(r.createdAt)].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    {r.title && <p className="font-medium">{r.title}</p>}
                    {r.body && <p className="whitespace-pre-line break-words">{r.body}</p>}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {r.status === 'new' ? (
                        <>
                          <SmallButton onClick={() => toTask(r)}>В задачу</SmallButton>
                          <SmallButton onClick={() => mark(r, 'read')}>Прочитано</SmallButton>
                        </>
                      ) : (
                        <SmallButton onClick={() => mark(r, 'new')}>Вернуть в новые</SmallButton>
                      )}
                    </div>
                  </li>
                ))}
              </Rows>
            )}
          </Section>
        </>
      )}
    </Page>
  );
}

const TOP_COUNTRIES = 5;
const countryName = (() => {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(['ru'], { type: 'region' });
  } catch {
    names = null;
  }
  return (code: string) => names?.of(code.toUpperCase()) ?? code.toUpperCase();
})();
const stars1 = (n: number) => n.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const tone = (n: number) => (n < 3 ? 'text-destructive' : n < 4 ? 'text-warning' : 'text-success');

/** Each app's stars: over all countries, and the countries with most ratings, the rest on request. */
function Ratings({ ratings, nameOf }: { ratings: FeedbackResponse['ratings'] | undefined; nameOf: (id: string | null) => string }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!ratings || ratings.apps.length === 0) return null;
  return (
    <Section title="Оценки" aside={ratings.readAt ? `прочитаны ${when(ratings.readAt)}` : 'ещё не прочитаны'}>
      <Rows>
        {ratings.apps.map((a) => {
          const all = open === a.app;
          const shown = all ? a.countries : a.countries.slice(0, TOP_COUNTRIES);
          return (
            <li key={a.app} className="flex flex-col gap-2 px-3 py-3 text-sm" data-testid="rating-app">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium">{a.name}</span>
                {a.projectId && nameOf(a.projectId) !== a.name && <Chip>{nameOf(a.projectId)}</Chip>}
                {a.average === null ? (
                  <span className="text-muted-foreground">оценок нет</span>
                ) : (
                  <>
                    <span className={`tabular-nums font-medium ${tone(a.average)}`} data-testid="rating-average">
                      ★ {stars1(a.average)}
                    </span>
                    <span className="text-muted-foreground">{plural(a.count, ['оценка', 'оценки', 'оценок'])}</span>
                  </>
                )}
              </div>
              {shown.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label={`Оценки ${a.name} по странам`}>
                  {shown.map((c) => (
                    <li key={c.country} className="rounded-md border px-2 py-0.5 text-xs" data-testid="rating-country">
                      {countryName(c.country)} <span className={`tabular-nums ${tone(c.average)}`}>★ {stars1(c.average)}</span>{' '}
                      <span className="tabular-nums text-muted-foreground">· {c.count}</span>
                    </li>
                  ))}
                  {a.countries.length > TOP_COUNTRIES && (
                    <li>
                      <SmallButton variant="ghost" aria-expanded={all} onClick={() => setOpen(all ? null : a.app)}>
                        {all ? 'Свернуть' : `Все страны: ${a.countries.length}`}
                      </SmallButton>
                    </li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </Rows>
    </Section>
  );
}
