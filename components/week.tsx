'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { weekSpan, type WeekReport } from '@/lib/domain/week';
import { plural } from './format';
import { Chip, EmptyRow, Notice, Page, Rows, Section, link } from './page';
import { Skeleton } from './ui/skeleton';

function useWeek() {
  const router = useRouter();
  const [data, setData] = useState<WeekReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch('/api/week', { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) return router.replace('/login');
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as WeekReport;
        if (alive) setData(body);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [router]);
  return { data, failed };
}

const STATUS: Record<string, string> = { done: 'сделана', dropped: 'отменена' };

/** The week across every project: what got done, what stalled, what waits, the standard, the numbers. */
export function Week() {
  const { data: r, failed } = useWeek();
  return (
    <Page title="Неделя" aside={r && <span data-testid="week-span">{weekSpan(r.from, r.to)} · в Telegram по пятницам в 18:00</span>}>
      {failed && <Notice tone="error">Не удалось загрузить неделю. Обновите страницу.</Notice>}
      {!r && !failed && <Skeleton className="h-64 w-full rounded-xl" />}
      {r && (
        <>
          <div className="grid grid-cols-3 gap-2" data-testid="week-totals">
            <Total label="Смержено PR" value={r.totals.merged} />
            <Total label="Закрыто задач" value={r.totals.done} />
            <Total label="Отменено" value={r.totals.dropped} />
          </div>

          <Section title="Сделано">
            {r.projects.length === 0 ? (
              <EmptyRow>За неделю ничего не смержено и не закрыто.</EmptyRow>
            ) : (
              <Rows>
                {r.projects.map((p) => (
                  <li key={p.id ?? p.name} className="flex flex-col gap-1.5 px-3 py-2.5 text-sm" data-testid="week-project">
                    <span className="font-medium">{p.name}</span>
                    {p.closed.map((c) => (
                      <span key={`${c.repo}:${c.id}`} className="flex flex-wrap items-baseline gap-x-2">
                        <Chip tone={c.status === 'done' ? 'good' : 'plain'}>{STATUS[c.status ?? ''] ?? 'закрыта'}</Chip>
                        <a href={c.url} target="_blank" rel="noreferrer" className={link}>
                          {c.title}
                        </a>
                        {c.pr && <span className="text-xs text-muted-foreground">PR #{c.pr}</span>}
                      </span>
                    ))}
                    {p.merged.map((m) => (
                      <span key={`${m.repo}#${m.number}`} className="flex flex-wrap items-baseline gap-x-2">
                        <Chip tone="plain">PR</Chip>
                        <a href={m.url} target="_blank" rel="noreferrer" className={link}>
                          #{m.number} {m.title}
                        </a>
                      </span>
                    ))}
                  </li>
                ))}
              </Rows>
            )}
          </Section>

          {r.releases.length > 0 && (
            <Section title="Выпуски">
              <Rows>
                {r.releases.map((x) => (
                  <li key={x.project} data-testid="week-release" className="flex flex-col gap-1 px-4 py-3 text-sm">
                    <span className="font-medium">{x.project}</span>
                    {x.lines.map((l) => (
                      <span key={l} className="text-muted-foreground">
                        {l}
                      </span>
                    ))}
                  </li>
                ))}
              </Rows>
            </Section>
          )}

          <Section title="Застряло">
            {r.stalled.length === 0 ? (
              <EmptyRow>Ничего не встало.</EmptyRow>
            ) : (
              <Rows>
                {r.stalled.map((s, i) => (
                  <Line key={i} project={s.project} text={s.text} days={s.days} />
                ))}
              </Rows>
            )}
          </Section>

          <Section title="Дольше всего ждёт вас">
            {r.waiting.length === 0 ? (
              <EmptyRow>Вас ничего не ждёт.</EmptyRow>
            ) : (
              <Rows>
                {r.waiting.map((w, i) => (
                  <Line key={i} project={w.project} text={w.text} days={w.days} url={w.url} />
                ))}
              </Rows>
            )}
          </Section>

          {r.standard && (
            <Section title="Стандарт" aside={r.standard.lastAudit ? `последний аудит: ${r.standard.lastAudit}` : 'аудита ещё не было'}>
              <Rows>
                <li className="px-3 py-2.5 text-sm">Соблюдают: {plural(r.standard.ok, ['проект', 'проекта', 'проектов'])}</li>
                {r.standard.issues.map((i) => (
                  <li key={i.project} className="px-3 py-2.5 text-sm">
                    {i.project}: <span className="text-warning">{plural(i.issues, ['замечание', 'замечания', 'замечаний'])}</span>
                  </li>
                ))}
              </Rows>
            </Section>
          )}

          {r.metrics.length > 0 && (
            <Section title="Цифры за неделю" aside="против прошлой недели">
              <Rows>
                {r.metrics.map((m) => (
                  <li key={m} className="px-3 py-2.5 text-sm">
                    {m}
                  </li>
                ))}
              </Rows>
            </Section>
          )}
        </>
      )}
    </Page>
  );
}

function Total({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border bg-card px-3 py-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function Line({ project, text, days, url }: { project: string; text: string; days: number; url?: string | null }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
      <Chip>{project}</Chip>
      <span className="min-w-0 flex-1 break-words">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className={link}>
            {text}
          </a>
        ) : (
          text
        )}
      </span>
      <span className="text-xs tabular-nums text-muted-foreground">{days} дн</span>
    </li>
  );
}
