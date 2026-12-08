import type { TaskRow } from './backlog';
import type { SessionState } from './types';

/**
 * The autonomous manager: which ready tasks of the projects can be handed to a Claude session now,
 * by the standard's rules (DoR) and the owner's limits. Pure; the store keeps the launches, the
 * owner starts the sessions from the backlog page (`claudeLinks`).
 */

export type ManagerMode = 'off' | 'propose' | 'auto';
export type LaunchStatus = 'approved' | 'claimed' | 'started' | 'failed' | 'dismissed' | 'released';

export interface Launch {
  id: string;
  repo: string;
  taskId: string;
  title: string;
  projectId: string | null;
  status: LaunchStatus;
  createdAt: Date;
  claimedAt: Date | null;
  startedAt: Date | null;
  sessionId: string | null;
  error: string | null;
}

export interface ManagerInput {
  /** The open tasks of every project, as the backlog panel reads them from `main`. */
  tasks: TaskRow[];
  launches: Launch[];
  openPrs: { repo: string; branch: string; title: string; number: number }[];
  sessions: { id: string; state: SessionState; archived: boolean }[];
  /** Repositories that ran macOS jobs lately: their sessions use the shared macOS runners. */
  macRepos: Set<string>;
  /** Somebody waits in the macOS queue right now. */
  macWaiting: boolean;
}

export interface Candidate {
  task: TaskRow;
  /** The owner's approval, when there is one. */
  launch: Launch | null;
}

export interface ManagerPlan {
  candidates: Candidate[];
  toClaim: Candidate[];
  skipped: { task: TaskRow; reason: string }[];
  running: Launch[];
  /** Launches that hold their task but no slot (the session waits for a merge, or stopped): releasable. */
  held: Launch[];
  startedToday: number;
}

export interface ManagerLimits {
  mode: ManagerMode;
  dailyLimit: number;
  concurrentLimit: number;
}

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** A claim with no session after this was lost: the task is free again. */
const CLAIM_TTL = 60 * MINUTE;
/** A session the manager started counts against the limit at most this long. */
const SLOT_TTL = 3 * DAY;
/** A task word shorter than this is not matched against PRs. */
const MIN_WORD = 6;
/** «Не сейчас» keeps a task out of the proposals this long. */
const DISMISS_TTL = 14 * DAY;

export const taskKey = (repo: string, taskId: string) => `${repo}:${taskId}`;

/** The task's own words, without the date: what a branch or a PR title of it would carry. */
export const taskWord = (taskId: string): string => taskId.replace(/^\d{4}-\d{2}-\d{2}-/, '');

export function holdsTask(l: Launch, openTasks: Set<string>, now: Date): boolean {
  if (!openTasks.has(taskKey(l.repo, l.taskId))) return false;
  if (l.status === 'approved' || l.status === 'started') return true;
  if (l.status === 'claimed') return now.getTime() - (l.claimedAt ?? l.createdAt).getTime() < CLAIM_TTL;
  return false;
}

/** The owner started it from the page: nobody claimed it, and its session is not known. */
export const startedByOwner = (l: Launch): boolean => l.status === 'started' && l.claimedAt === null;

export function holdsSlot(l: Launch, sessions: ManagerInput['sessions'], openTasks: Set<string>, now: Date): boolean {
  if (l.status !== 'claimed' && l.status !== 'started') return false;
  // The limits are for what runs on its own; what the owner starts by hand is theirs to count.
  if (startedByOwner(l)) return false;
  if (!holdsTask(l, openTasks, now)) return false;
  const since = (l.startedAt ?? l.claimedAt ?? l.createdAt).getTime();
  if (now.getTime() - since >= SLOT_TTL) return false;
  // A session that is done, archived or waits for the owner (to merge its PR, or to answer) spends
  // nothing more: its slot is free, though the launch still holds the task until it is closed.
  const s = l.sessionId ? sessions.find((x) => x.id === l.sessionId) : undefined;
  return !(s && (s.archived || s.state === 'done' || s.state === 'needs_owner'));
}

const qualifies = (t: TaskRow) =>
  t.status === 'ready' && !t.needsOwner && !t.branch && t.pr === null && (t.size === 's' || t.size === 'm');

/** By priority; within one, the projects take turns, each giving its oldest task first. */
function order(tasks: TaskRow[]): TaskRow[] {
  const byPriority = new Map<number, TaskRow[]>();
  for (const t of tasks) {
    const p = t.priority ?? 9;
    byPriority.set(p, [...(byPriority.get(p) ?? []), t]);
  }
  const out: TaskRow[] = [];
  for (const p of [...byPriority.keys()].sort((a, b) => a - b)) {
    const queues = new Map<string, TaskRow[]>();
    for (const t of [...byPriority.get(p)!].sort((a, b) => a.id.localeCompare(b.id))) {
      queues.set(t.projectId, [...(queues.get(t.projectId) ?? []), t]);
    }
    while (queues.size > 0) {
      const round = [...queues.entries()].map(([k, q]) => [k, q.shift()!] as const).sort((a, b) => a[1].id.localeCompare(b[1].id));
      for (const [k, t] of round) {
        out.push(t);
        if (queues.get(k)!.length === 0) queues.delete(k);
      }
    }
  }
  return out;
}

export function planLaunches(input: ManagerInput, cfg: ManagerLimits, now: Date): ManagerPlan {
  const openTasks = new Set(input.tasks.map((t) => taskKey(t.repo, t.id)));
  const live = input.launches.filter((l) => holdsTask(l, openTasks, now));
  const running = input.launches.filter((l) => holdsSlot(l, input.sessions, openTasks, now));
  const held = live.filter((l) => l.status !== 'approved' && !running.includes(l));
  const busyProjects = new Set(running.map((l) => l.projectId ?? l.repo));
  const today = now.toISOString().slice(0, 10);
  const startedToday = input.launches.filter(
    (l) => (l.status === 'claimed' || l.status === 'started') && (l.claimedAt ?? l.createdAt).toISOString().slice(0, 10) === today,
  ).length;

  const candidates: Candidate[] = [];
  const skipped: ManagerPlan['skipped'] = [];
  for (const t of order(input.tasks.filter(qualifies))) {
    const key = taskKey(t.repo, t.id);
    const mine = live.find((l) => taskKey(l.repo, l.taskId) === key);
    if (mine && mine.status !== 'approved') {
      skipped.push({ task: t, reason: 'запуск уже идёт' });
      continue;
    }
    const dismissed = input.launches.some(
      (l) => l.status === 'dismissed' && taskKey(l.repo, l.taskId) === key && now.getTime() - l.createdAt.getTime() < DISMISS_TTL,
    );
    if (dismissed) continue;
    // Too short a word («ui», «docs») would match unrelated PRs; the launched session checks again itself.
    const word = taskWord(t.id).toLowerCase();
    const pr =
      word.length >= MIN_WORD &&
      input.openPrs.find((p) => p.repo === t.repo && (p.branch.toLowerCase().includes(word) || p.title.toLowerCase().includes(word)));
    if (pr) {
      skipped.push({ task: t, reason: `в работе: PR #${pr.number}` });
      continue;
    }
    if (input.macWaiting && input.macRepos.has(t.repo)) {
      skipped.push({ task: t, reason: 'ждёт очередь macOS' });
      continue;
    }
    if (busyProjects.has(t.projectId ?? t.repo)) {
      skipped.push({ task: t, reason: 'у проекта уже идёт сессия менеджера' });
      continue;
    }
    candidates.push({ task: t, launch: mine ?? null });
  }

  const toClaim: Candidate[] = [];
  if (cfg.mode !== 'off') {
    let room = Math.min(cfg.dailyLimit - startedToday, cfg.concurrentLimit - running.length);
    const taken = new Set<string>();
    for (const c of candidates) {
      if (room <= 0) break;
      if (cfg.mode === 'propose' && !c.launch) continue;
      if (taken.has(c.task.projectId)) continue;
      toClaim.push(c);
      taken.add(c.task.projectId);
      room--;
    }
  }
  return { candidates, toClaim, skipped, running, held, startedToday };
}

/** What the launched session is told: take this one task by the standard, up to a green PR. */
export function launchPrompt(t: TaskRow): string {
  const path = `docs/backlog/${t.id}.md`;
  return [
    `Ты сессия, которую запустил менеджер Warehouse. Твоя задача — одна: «${t.title}» в репозитории ${t.repo}, файл ${path} (${t.url}).`,
    '',
    `0. Если репозитория ${t.repo} нет в рабочей папке, подключи его: в облачной сессии — инструмент add_repo (owner = ${t.repo.split('/')[0]}, repo = ${t.repo.split('/')[1]}, access = "push"), затем клонируй его командой, которую даст инструмент, и работай в клоне; в локальной сессии работай в его клоне, а если открыта другая папка — закончи строкой «Статус: ждёт владельца — откройте сессию в папке ${t.repo.split('/')[1]}».`,
    '',
    'Работай по стандарту ведения проекта (блок «Стандарт ведения проекта» в CLAUDE.md репозитория):',
    `1. Прочитай docs/project.md и ${path}. Проверь DoR: задача должна быть ready, с «Зачем» и «Готово, когда», без вопроса к владельцу. Проверь, что её никто не взял: нет открытого PR, который меняет ${path} или называет «${t.id}». Если задача не готова или взята — не начинай, ничего не меняй и закончи строкой «Статус: ждёт владельца — <что не так с задачей>».`,
    '2. Работай в своей ветке claude/…: поставь в задаче status: in-progress, branch и updated.',
    '3. Сделай задачу: сначала падающий тест, где он уместен; проверки репозитория перед пушем.',
    `4. Открой PR в main, в заголовке — id задачи «${t.id}», и доведи CI до зелёного: запушил — прочитай логи прогона.`,
    '5. Пройди DoD: задача в docs/archive/backlog/ со status: done и номером PR, устаревшие документы обновлены, новое записано задачами.',
    '6. Не мержи PR: мержит владелец. Не запускай TestFlight, деплой и другие выпуски.',
    '',
    'Закончи последней строкой «Статус: ждёт владельца — мерж PR #<номер>» или, если упёрся, «Статус: ждёт владельца — <что нужно от владельца>».',
  ].join('\n');
}

/** Claude Desktop takes a prompt this long at most in its link (the documented limit of `q`). */
const LINK_PROMPT_MAX = 5000;

/**
 * Where «Запустить» sends the owner: a new session of Claude Desktop with the prompt in its box,
 * or, without the app, Claude on the web (the prompt goes by the clipboard there).
 */
export function claudeLinks(prompt: string): { desktop: string; web: string } {
  const desktop = prompt.length > LINK_PROMPT_MAX ? 'claude://code/new' : `claude://code/new?q=${encodeURIComponent(prompt)}`;
  return { desktop, web: 'https://claude.ai/code' };
}
