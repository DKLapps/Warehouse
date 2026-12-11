import type { ItemKind, ItemLevel } from './attention';
import type { StoredItem } from './items';
import type { Snapshot } from './types';

const MINUTE = 60_000;
export const NO_PROJECT = 'Без проекта';

/** Mirrors SourceHealth in the store; declared here so the domain stays free of store imports. */
export interface SourceReading {
  source: string;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  note: string | null;
}

export interface AttentionRow {
  id: string;
  level: ItemLevel;
  kind: ItemKind;
  project: string;
  text: string;
  ageMin: number;
  /** Not yet sent to Telegram: the owner has not been told about it. */
  fresh: boolean;
  prUrl: string | null;
}

export interface ProjectView {
  id: string;
  name: string;
  /** Open items of this project. */
  waiting: number;
}

export interface BoardView {
  generatedAt: string;
  attention: AttentionRow[];
  snoozed: number;
  projects: ProjectView[];
  warnings: string[];
}

const prUrl = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`;

/** The service's open items, the projects and what is wrong with the sources, for the pages. */
export function buildBoardView(snap: Snapshot, items: StoredItem[], sources: SourceReading[], now: Date): BoardView {
  const age = (d: Date) => Math.max(0, Math.round((now.getTime() - d.getTime()) / MINUTE));
  const projectName = new Map(snap.projects.map((p) => [p.id, p.name]));
  const nameOf = (id: string | null) => (id ? projectName.get(id) : undefined) ?? NO_PROJECT;
  const open = items.filter((i) => i.status === 'open');

  const attention = open
    .slice()
    .sort(
      (a, b) =>
        Number(a.level === 'note') - Number(b.level === 'note') ||
        Number(a.notifiedAt !== null) - Number(b.notifiedAt !== null) ||
        b.since.getTime() - a.since.getTime(),
    )
    .map(
      (i): AttentionRow => ({
        id: i.id,
        level: i.level,
        kind: i.kind,
        project: nameOf(i.projectId),
        text: i.text,
        ageMin: age(i.since),
        fresh: i.notifiedAt === null,
        prUrl: i.pr ? prUrl(i.pr.repo, i.pr.number) : null,
      }),
    );

  const projects = snap.projects
    .map((p): ProjectView => ({ id: p.id, name: p.name, waiting: open.filter((i) => i.projectId === p.id).length }))
    .sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || a.name.localeCompare(b.name, 'ru'));

  return {
    generatedAt: now.toISOString(),
    attention,
    snoozed: items.filter((i) => i.status === 'snoozed').length,
    projects,
    warnings: sourceWarnings(sources, now),
  };
}

function sourceWarnings(sources: SourceReading[], now: Date): string[] {
  const by = new Map(sources.map((s) => [s.source, s]));
  const lateBy = (name: string, minutes: number) => {
    const ok = by.get(name)?.lastOkAt;
    return !ok || now.getTime() - ok.getTime() > minutes * MINUTE;
  };
  const out: string[] = [];
  const hook = by.get('github_webhook');
  if (hook?.lastErrorAt && (!hook.lastOkAt || hook.lastErrorAt.getTime() > hook.lastOkAt.getTime())) {
    out.push(`Вебхуки GitHub: ${hook.note ?? 'последняя доставка не обработана'}`);
  }
  const docs = by.get('docs_sync');
  if (docs?.lastErrorAt && (!docs.lastOkAt || docs.lastErrorAt.getTime() > docs.lastOkAt.getTime())) {
    out.push(`Документы проектов не прочитаны: ${docs.note ?? 'ошибка чтения'}`);
  }
  // The tick comes hourly and re-reads GitHub each time; three missed hours are news.
  if (lateBy('github_resync', 3 * 60)) out.push('GitHub не сверялся больше трёх часов — данные о PR могут быть устаревшими');
  // Vercel's cron (twice a day) guarantees the morning digest; it is news only
  // where it has arrived before.
  if (by.get('vercel_cron')?.lastOkAt && lateBy('vercel_cron', 24 * 60)) {
    out.push('Cron Vercel не приходил больше суток — утренняя сводка держится только на расписании GitHub');
  }
  return out;
}
