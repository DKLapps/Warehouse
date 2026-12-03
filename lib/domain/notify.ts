import type { ItemKind } from './attention';
import type { StoredItem } from './items';
import type { Project, Settings } from './types';

const MINUTE = 60_000;

/** Requests that may fix themselves within minutes are held back before they reach Telegram. */
const HELD: ReadonlySet<ItemKind> = new Set(['pr_ready', 'ci_failed']);

export type NotifyAction =
  | {
      type: 'send';
      itemIds: string[];
      text: string;
      digest: boolean;
      /** Digest only: the requests it carries, each as the message to send if the digest fails. */
      fallback?: { itemId: string; text: string }[];
    }
  | { type: 'edit'; itemId: string; messageId: number; text: string };

export interface NotifyPlan {
  actions: NotifyAction[];
  /**
   * True when this call is the morning digest moment, whether or not there was anything to send.
   * The caller records it, so that a note appearing later in the day waits for the next morning.
   */
  digestDue: boolean;
}

function minuteOfDay(now: Date, timezone: string): { minutes: number; seconds: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { minutes: get('hour') * 60 + get('minute'), seconds: get('second') };
}

function parseHHMM(s: string): number {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function inQuietHours(now: Date, cfg: Settings): boolean {
  const start = parseHHMM(cfg.quietStart);
  const end = parseHHMM(cfg.quietEnd);
  if (start === end) return false;
  const t = minuteOfDay(now, cfg.timezone).minutes;
  return start < end ? t >= start && t < end : t >= start || t < end;
}

/** The most recent moment quiet hours ended, at or before `now`. */
function lastQuietEnd(now: Date, cfg: Settings): Date {
  const { minutes, seconds } = minuteOfDay(now, cfg.timezone);
  const since = (minutes - parseHHMM(cfg.quietEnd) + 1440) % 1440;
  return new Date(now.getTime() - since * MINUTE - seconds * 1000 - now.getMilliseconds());
}

/** A titled part of the morning digest after its items. */
export interface DigestSection {
  title: string;
  lines: string[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function links(item: StoredItem, baseUrl: string): string {
  const out: string[] = [];
  if (item.sessionId?.startsWith('session_')) {
    out.push(`<a href="https://claude.ai/code/${item.sessionId}">сессия</a>`);
  }
  if (item.pr) out.push(`<a href="https://github.com/${item.pr.repo}/pull/${item.pr.number}">PR</a>`);
  out.push(`<a href="${baseUrl}">панель</a>`);
  return out.join(' · ');
}

/**
 * The Telegram text of one item (HTML mode). It deliberately carries no age: the text must stay
 * the same until the item itself changes, or every minute would look like an edit.
 */
export function formatItem(item: StoredItem, projectName: string, baseUrl: string): string {
  return `<b>${esc(projectName)}</b> · ${esc(item.text)}\n${links(item, baseUrl)}`;
}

/** Telegram refuses messages over 4096 characters; stay clear of it. */
const DIGEST_MAX_CHARS = 3800;
const DIGEST_LINE_CHARS = 200;

function formatDigest(
  requests: StoredItem[],
  notes: StoredItem[],
  nameOf: (i: StoredItem) => string,
  baseUrl: string,
  sections: DigestSection[] = [],
): string {
  const cut = (t: string) => (t.length > DIGEST_LINE_CHARS ? `${t.slice(0, DIGEST_LINE_CHARS - 1)}…` : t);
  const line = (i: StoredItem) => `• <b>${esc(nameOf(i))}</b> · ${esc(cut(i.text))}`;
  const footer = `\n<a href="${baseUrl}">Открыть панель</a>`;
  const more = (n: number) => `…и ещё ${n} — на панели`;
  const parts: string[] = [];
  let size = footer.length + more(999).length + 2;
  let hidden = 0;
  const add = (text: string): boolean => {
    if (size + text.length + 1 > DIGEST_MAX_CHARS) return false;
    parts.push(text);
    size += text.length + 1;
    return true;
  };
  const section = (title: string, items: StoredItem[]) => {
    if (items.length === 0) return;
    if (parts.length > 0) add('');
    if (!add(`<b>${title}: ${items.length}</b>`)) {
      hidden += items.length;
      return;
    }
    for (const i of items) if (hidden > 0 || !add(line(i))) hidden++;
  };
  section('Ждёт вас', requests);
  section('Заметки', notes);
  // The sections (metrics, the manager) follow the items, and only while everything above fitted.
  for (const sec of sections) {
    if (sec.lines.length === 0 || hidden > 0) continue;
    if (parts.length > 0) add('');
    if (add(`<b>${esc(sec.title)}</b>`)) for (const n of sec.lines) if (!add(`• ${esc(cut(n))}`)) break;
  }
  if (hidden > 0) parts.push(more(hidden));
  parts.push(footer);
  return parts.join('\n');
}

/** True in the minute (or the first run after it) when the morning digest is due. */
export function isDigestDue(now: Date, cfg: Settings): boolean {
  if (cfg.telegramChatId === null || inQuietHours(now, cfg)) return false;
  return cfg.lastDigestAt === null || cfg.lastDigestAt.getTime() < lastQuietEnd(now, cfg).getTime();
}

export function planNotifications(
  items: StoredItem[],
  projects: Project[],
  now: Date,
  cfg: Settings,
  baseUrl: string,
  /** More of the morning digest (yesterday's numbers, the manager); it goes out for them alone. */
  sections: DigestSection[] = [],
): NotifyPlan {
  if (cfg.telegramChatId === null || inQuietHours(now, cfg)) return { actions: [], digestDue: false };

  const names = new Map(projects.map((p) => [p.id, p.name]));
  const nameOf = (i: StoredItem) => (i.projectId ? names.get(i.projectId) : undefined) ?? 'Без проекта';
  const open = items.filter((i) => i.status === 'open');
  const pending = open.filter((i) => i.notifiedAt === null);
  const due = pending.filter(
    (i) =>
      i.level === 'request' &&
      (!HELD.has(i.kind) || now.getTime() - i.firstSeenAt.getTime() >= cfg.notifyDelayMin * MINUTE),
  );

  const actions: NotifyAction[] = [];
  for (const i of open) {
    if (i.notifiedAt === null || i.telegramMessageId === null) continue;
    const text = formatItem(i, nameOf(i), baseUrl);
    if (text !== i.notifiedText) actions.push({ type: 'edit', itemId: i.id, messageId: i.telegramMessageId, text });
  }

  const digestDue = isDigestDue(now, cfg);
  if (digestDue) {
    const notes = pending.filter((i) => i.level === 'note');
    if (due.length + notes.length + sections.reduce((n, s) => n + s.lines.length, 0) > 0) {
      actions.push({
        type: 'send',
        itemIds: [...due, ...notes].map((i) => i.id),
        text: formatDigest(due, notes, nameOf, baseUrl, sections),
        digest: true,
        fallback: due.map((i) => ({ itemId: i.id, text: formatItem(i, nameOf(i), baseUrl) })),
      });
    }
    return { actions, digestDue: true };
  }

  for (const i of due) {
    actions.push({ type: 'send', itemIds: [i.id], text: formatItem(i, nameOf(i), baseUrl), digest: false });
  }
  return { actions, digestDue: false };
}
