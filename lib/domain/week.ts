/**
 * The weekly report: a look back over seven days across every project. What got done (merged PRs,
 * closed tasks), what stalled, what has waited for the owner longest, how the projects keep to
 * the standard, and the products' week in numbers. Telegram gets it on Friday evening; the «Неделя»
 * page shows the same at any time. Pure: `lib/api/week.ts` gathers the facts.
 */
import { plural } from '@/components/format';
import type { TaskRow } from './backlog';
import type { StoredItem } from './items';
import { formatMoney, type KPI, type Money, type ProductMetrics } from './metrics';
import type { StandardSummary } from './standard';
import type { Project, PullRequest, Repo, Settings } from './types';

const DAY = 86_400_000;
const WEEK_DAYS = 7;
/** Friday, from 18:00 in the owner's time zone (and outside quiet hours). */
const WEEKLY_DAY = 'Fri';
const WEEKLY_MINUTE = 18 * 60;

/** A task that left docs/backlog/ for docs/archive/backlog/, as its archived copy says. */
export interface ClosedTask {
  id: string;
  title: string | null;
  status: string | null;
  pr: number | null;
}

export interface WeekInput {
  projects: Project[];
  repos: Repo[];
  /** PRs merged lately; the report keeps the last seven days. */
  merged: PullRequest[];
  closed: (ClosedTask & { repo: string; closedAt: Date })[];
  /** Items that are not resolved. */
  items: StoredItem[];
  /** Tasks that wait for the owner (`needs-owner`). */
  ownerTasks: TaskRow[];
  standard: StandardSummary | null;
  /** The products over the last seven days against the seven before; null without metrics. */
  metrics: ProductMetrics[] | null;
  /** Each project's releases of the week (`weekReleaseLines`); empty without App Store Connect. */
  releases?: Record<string, string[]>;
}

export interface WeekProject {
  id: string | null;
  name: string;
  merged: { repo: string; number: number; title: string; url: string }[];
  closed: { repo: string; id: string; title: string; status: string | null; pr: number | null; url: string }[];
}

export interface WeekReport {
  /** ISO days: the week runs from `from` to `to`, today. */
  from: string;
  to: string;
  totals: { merged: number; done: number; dropped: number };
  /** Projects with something done this week, in the projects' order. */
  projects: WeekProject[];
  stalled: { project: string; text: string; days: number }[];
  /** What has waited for the owner longest: open requests and owner tasks, oldest first. */
  waiting: { project: string; text: string; days: number; url: string | null }[];
  standard: { ok: number; issues: { project: string; issues: number }[]; lastAudit: string | null } | null;
  metrics: string[];
  /** What reached the App Store, went to Apple, came back, and the TestFlight builds, by project. */
  releases: { project: string; lines: string[] }[];
}

const WAITING_LIMIT = 5;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const wholeDays = (from: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY));

export function weeklyReport(input: WeekInput, now: Date): WeekReport {
  const since = now.getTime() - WEEK_DAYS * DAY;
  const repoOf = new Map(input.repos.map((r) => [r.fullName, r]));
  const nameOf = new Map(input.projects.map((p) => [p.id, p.name]));
  const projectName = (id: string | null) => (id ? nameOf.get(id) : undefined) ?? 'Без проекта';
  const byProject = new Map<string | null, WeekProject>();
  const bucket = (repo: string) => {
    const id = repoOf.get(repo)?.projectId ?? null;
    const p = byProject.get(id) ?? { id, name: projectName(id), merged: [], closed: [] };
    byProject.set(id, p);
    return p;
  };

  const merged = input.merged.filter((p) => p.state === 'merged' && p.updatedAt.getTime() >= since);
  for (const p of merged) {
    bucket(p.repo).merged.push({ repo: p.repo, number: p.number, title: p.title, url: `https://github.com/${p.repo}/pull/${p.number}` });
  }
  const closed = input.closed.filter((t) => t.closedAt.getTime() >= since);
  for (const t of closed) {
    const branch = repoOf.get(t.repo)?.defaultBranch ?? 'main';
    bucket(t.repo).closed.push({
      repo: t.repo,
      id: t.id,
      title: t.title ?? t.id,
      status: t.status,
      pr: t.pr,
      url: `https://github.com/${t.repo}/blob/${branch}/docs/archive/backlog/${t.id}.md`,
    });
  }
  const order = new Map(input.projects.map((p, i) => [p.id as string | null, i]));
  const projects = [...byProject.values()].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));

  const open = input.items.filter((i) => i.status === 'open');
  const stalled = open
    .filter((i) => i.kind === 'task_stalled' || i.kind === 'pr_stalled')
    .sort((a, b) => a.since.getTime() - b.since.getTime())
    .map((i) => ({ project: projectName(i.projectId), text: i.text, days: wholeDays(i.since, now) }));

  const waiting = [
    ...open
      .filter((i) => i.level === 'request')
      .map((i) => ({
        project: projectName(i.projectId),
        text: i.text,
        days: wholeDays(i.since, now),
        url: i.pr ? `https://github.com/${i.pr.repo}/pull/${i.pr.number}` : i.sessionId?.startsWith('session_') ? `https://claude.ai/code/${i.sessionId}` : null,
      })),
    ...input.ownerTasks
      .filter((t) => t.needsOwner)
      .map((t) => ({
        project: t.project,
        text: `${t.title}: ${t.needsOwner}`,
        days: t.updated && /^\d{4}-\d{2}-\d{2}$/.test(t.updated) ? wholeDays(new Date(`${t.updated}T00:00:00Z`), now) : 0,
        url: t.url,
      })),
  ]
    .sort((a, b) => b.days - a.days)
    .slice(0, WAITING_LIMIT);

  let standard: WeekReport['standard'] = null;
  if (input.standard) {
    const reports = Object.entries(input.standard.byProject);
    standard = {
      ok: reports.filter(([, r]) => r.state === 'ok').length,
      issues: reports.filter(([, r]) => r.state === 'issues').map(([id, r]) => ({ project: projectName(id), issues: r.issues })),
      lastAudit: input.standard.lastAudit,
    };
  }

  return {
    from: isoDay(new Date(since)),
    to: isoDay(now),
    totals: {
      merged: merged.length,
      done: closed.filter((t) => t.status === 'done').length,
      dropped: closed.filter((t) => t.status === 'dropped').length,
    },
    projects,
    stalled,
    waiting,
    standard,
    metrics: input.metrics ? weekMetricLines(input.metrics) : [],
    releases: input.projects.flatMap((p) => {
      const lines = input.releases?.[p.id] ?? [];
      return lines.length > 0 ? [{ project: p.name, lines }] : [];
    }),
  };
}

function change(k: KPI<number | Money>): string {
  if (k.change === null) return '';
  if (k.change === 'new') return ' (новое)';
  const pct = Math.round(k.change * 100);
  return ` (${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)} %)`;
}

/** A line per product: its installs, trials and revenue over the week, against the week before. */
export function weekMetricLines(products: ProductMetrics[]): string[] {
  const lines: string[] = [];
  for (const p of products) {
    const parts: string[] = [];
    if (p.installs.value !== null) parts.push(plural(p.installs.value, ['установка', 'установки', 'установок']) + change(p.installs));
    if (p.trials.value !== null) parts.push(plural(p.trials.value, ['пробный', 'пробных', 'пробных']) + change(p.trials));
    if (p.revenue.value !== null) parts.push(`выручка ${formatMoney(p.revenue.value)}${change(p.revenue)}`);
    if (parts.length > 0) lines.push(`${p.name}: ${parts.join(', ')}`);
  }
  return lines;
}

function local(now: Date, timezone: string): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: get('weekday'), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** True on Friday evening in the owner's time zone, outside quiet hours, until the report goes out. */
export function isWeeklyDue(now: Date, cfg: Settings): boolean {
  if (cfg.telegramChatId === null) return false;
  const { weekday, minutes } = local(now, cfg.timezone);
  if (weekday !== WEEKLY_DAY || minutes < WEEKLY_MINUTE) return false;
  const [qh, qm] = cfg.quietStart.split(':').map(Number);
  const quietFrom = (qh ?? 0) * 60 + (qm ?? 0);
  if (quietFrom > WEEKLY_MINUTE && minutes >= quietFrom) return false;
  // Sent less than a day ago: this Friday's already went out.
  return cfg.lastWeeklyAt === null || now.getTime() - cfg.lastWeeklyAt.getTime() > DAY;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MAX_CHARS = 3800;
const LINE_CHARS = 160;
const LIST_LIMIT = 6;

/** "4–11 дек.", "28 нояб. – 5 дек.". */
export function weekSpan(from: string, to: string): string {
  const fmt = (d: string, month: boolean) =>
    new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', ...(month ? { month: 'short' } : {}) }).format(new Date(`${d}T00:00:00Z`));
  return from.slice(5, 7) === to.slice(5, 7) ? `${fmt(from, false)}–${fmt(to, true)}` : `${fmt(from, true)} – ${fmt(to, true)}`;
}

/** The report as one Telegram message (HTML mode). */
export function formatWeek(r: WeekReport, baseUrl: string): string {
  const cut = (t: string) => esc(t.length > LINE_CHARS ? `${t.slice(0, LINE_CHARS - 1)}…` : t);
  const parts: string[] = [`<b>Неделя ${weekSpan(r.from, r.to)}</b>`];
  const list = (title: string, lines: string[]) => {
    if (lines.length === 0) return;
    parts.push('', `<b>${title}</b>`, ...lines.slice(0, LIST_LIMIT).map((l) => `• ${l}`));
    if (lines.length > LIST_LIMIT) parts.push(`…и ещё ${lines.length - LIST_LIMIT}`);
  };
  const done = [`Смержено PR: ${r.totals.merged}`, `Закрыто задач: ${r.totals.done}`];
  if (r.totals.dropped > 0) done.push(`отменено: ${r.totals.dropped}`);
  parts.push(done.join(' · '));
  list(
    'Сделано',
    r.projects.map((p) => {
      const what = [p.merged.length > 0 ? `PR: ${p.merged.length}` : '', p.closed.length > 0 ? `задачи: ${p.closed.length}` : ''].filter(Boolean).join(', ');
      const titles = [...p.closed.map((c) => c.title), ...p.merged.map((m) => m.title)].slice(0, 3);
      return `<b>${esc(p.name)}</b> (${what}): ${cut(titles.join('; '))}`;
    }),
  );
  list('Выпуски', r.releases.map((x) => `<b>${esc(x.project)}</b>: ${cut(x.lines.join('; '))}`));
  list('Застряло', r.stalled.map((s) => `<b>${esc(s.project)}</b> · ${cut(s.text)} · ${s.days} дн`));
  list('Дольше всего ждёт вас', r.waiting.map((w) => `<b>${esc(w.project)}</b> · ${cut(w.text)} · ${w.days} дн`));
  if (r.standard) {
    const lines = [`соблюдают: ${r.standard.ok}`, ...r.standard.issues.map((i) => `<b>${esc(i.project)}</b>: ${plural(i.issues, ['замечание', 'замечания', 'замечаний'])}`)];
    lines.push(r.standard.lastAudit ? `последний аудит: ${r.standard.lastAudit}` : 'аудита ещё не было');
    list('Стандарт', lines);
  }
  list('Цифры за неделю', r.metrics.map(cut));
  const footer = `\n<a href="${baseUrl}/week">Открыть неделю</a>`;
  // Whole lines go from the end until it fits: a cut through a tag would make Telegram refuse it.
  while (parts.length > 1 && parts.join('\n').length + footer.length + 2 > MAX_CHARS) parts.pop();
  return parts.join('\n') + footer;
}
