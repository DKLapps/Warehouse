'use client';

import type { ReleaseRow } from '@/lib/domain/releases';
import { cn } from '@/lib/utils';
import { plural } from './format';
import { Rows, Section } from './page';

const TONE: Record<NonNullable<ReleaseRow['pending']>['tone'], string> = {
  rejected: 'text-destructive',
  owner: 'text-warning',
  plain: 'text-muted-foreground',
};

const ago = (days: number | null) => (days === null ? '' : days === 0 ? 'сегодня' : `${days} дн назад`);
const prs = (n: number | null) => (n ? `в main после неё ${plural(n, ['PR', 'PR', 'PR'])}` : null);

/** One line per app under the project's name: the App Store, what is on its way, TestFlight. */
export function ReleaseLine({ rows }: { rows: ReleaseRow[] }) {
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map((r) => (
        <span key={r.app} data-testid="release-line" className="block truncate text-xs text-muted-foreground">
          {rows.length > 1 && `${r.app}: `}
          {r.live ? `${r.live.version} в App Store` : 'нет в App Store'}
          {r.pending && <span className={TONE[r.pending.tone]}> · {r.pending.version} {r.pending.label}</span>}
          {r.build && ` · TestFlight ${r.build.name}`}
        </span>
      ))}
    </>
  );
}

/** The project page's account of each app: what people have, what Apple holds, what testers have. */
export function ReleasesSection({ rows }: { rows: ReleaseRow[] }) {
  if (rows.length === 0) return null;
  return (
    <Section title="Выпуски">
      <Rows>
        {rows.map((r) => (
          <li key={r.app} data-testid="release-app" className="flex flex-col gap-1 px-4 py-3 text-sm">
            {rows.length > 1 && <span className="font-medium">{r.app}</span>}
            <span>
              <span className="text-muted-foreground">App Store: </span>
              {r.live ? (
                <>
                  {r.live.version}
                  <span className="text-muted-foreground">
                    {r.live.days !== null && ` · сборка ${ago(r.live.days)}`}
                    {prs(r.prsSinceLive) && ` · ${prs(r.prsSinceLive)}`}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">ещё не вышло</span>
              )}
            </span>
            {r.pending && (
              <span data-testid="release-pending">
                <span className="text-muted-foreground">В пути: </span>
                {r.pending.version} <span className={cn(TONE[r.pending.tone], r.pending.tone !== 'plain' && 'font-medium')}>{r.pending.label}</span>
                <span className="text-muted-foreground"> · {r.pending.days === 0 ? 'с сегодняшнего дня' : `${r.pending.days} дн`}</span>
              </span>
            )}
            <span>
              <span className="text-muted-foreground">TestFlight: </span>
              {r.build ? (
                <>
                  {r.build.name}
                  <span className="text-muted-foreground">
                    {` · загружена ${ago(r.build.days)}`}
                    {prs(r.prsSinceBuild) && ` · ${prs(r.prsSinceBuild)}`}
                  </span>
                  {r.build.expiresInDays !== null && r.build.expiresInDays <= 7 && (
                    <span className="text-warning"> · истечёт через {r.build.expiresInDays} дн</span>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">сборок нет</span>
              )}
            </span>
          </li>
        ))}
      </Rows>
    </Section>
  );
}
