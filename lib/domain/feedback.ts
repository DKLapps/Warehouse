/**
 * Feedback (subsystem 6): the App Store reviews of the owner's apps, in one inbox. Which apps there
 * are comes from the passports (`links.store`); a bad new review is a note on the overview; a review
 * worth acting on goes to a Claude session as a task for the project's backlog. Pure: the tick
 * reads Apple (`lib/metrics/reviews.ts`), the store keeps the reviews.
 */
import type { DesiredItem } from './attention';
import { storeAppId } from './metrics';

export type ReviewStatus = 'new' | 'read' | 'task';

export interface Review {
  /** Apple's id of the review. */
  id: string;
  /** The App Store id of the app. */
  app: string;
  projectId: string | null;
  rating: number;
  title: string | null;
  body: string;
  nickname: string | null;
  territory: string | null;
  createdAt: Date;
  status: ReviewStatus;
}

export const BODY_LIMIT = 4000;
/** A review at or below this many stars is a note on the overview while it is new. */
export const LOW_RATING = 2;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Apple's `customerReviews` (JSON:API) as reviews of one app; anything malformed is left out. */
export function parseReviews(json: unknown, app: string, projectId: string | null): Review[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: Review[] = [];
  for (const raw of data) {
    const r = raw as { type?: unknown; id?: unknown; attributes?: Record<string, unknown> };
    if (r?.type !== 'customerReviews' || typeof r.id !== 'string' || !r.attributes) continue;
    const a = r.attributes;
    const rating = a.rating;
    const created = typeof a.createdDate === 'string' ? new Date(a.createdDate) : null;
    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5 || !created || Number.isNaN(created.getTime())) continue;
    out.push({
      id: r.id,
      app,
      projectId,
      rating,
      title: text(a.title),
      body: [...(text(a.body) ?? '')].slice(0, BODY_LIMIT).join(''),
      nickname: text(a.reviewerNickname),
      territory: text(a.territory),
      createdAt: created,
      status: 'new',
    });
  }
  return out;
}

/** Each project's app, from the store link in its passport; one app per project. */
export function appsFromDocs(
  repos: { fullName: string; projectId: string }[],
  docs: { repo: string; kind: string; fields: Record<string, unknown> }[],
): { app: string; projectId: string }[] {
  const projectOf = new Map(repos.map((r) => [r.fullName, r.projectId]));
  const out = new Map<string, { app: string; projectId: string }>();
  for (const d of docs) {
    if (d.kind !== 'project') continue;
    const links = d.fields.links;
    const store = links && typeof links === 'object' ? (links as Record<string, unknown>).store : undefined;
    const app = storeAppId(typeof store === 'string' ? store : null);
    const projectId = projectOf.get(d.repo);
    if (app && projectId && ![...out.values()].some((x) => x.projectId === projectId || x.app === app)) out.set(app, { app, projectId });
  }
  return [...out.values()];
}

const short = (r: Review) => {
  const t = r.title ?? r.body;
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
};

/** A new review of one or two stars: a note until the owner reads it or hands it on. */
export function reviewAlerts(reviews: Review[]): DesiredItem[] {
  return reviews
    .filter((r) => r.status === 'new' && r.rating <= LOW_RATING)
    .map((r) => ({
      key: `review:${r.id}`,
      kind: 'review_low' as const,
      level: 'note' as const,
      projectId: r.projectId,
      text: `отзыв ${r.rating}★: ${short(r)}`,
      sessionId: null,
      pr: null,
      repo: null,
      since: r.createdAt,
    }));
}

/** What a Claude session is told to turn a review into a task of the project. */
export function reviewPrompt(r: Review, project: string, repos: string[]): string {
  const quote = [r.title, r.body].filter(Boolean).join('\n\n').split('\n').map((l) => `> ${l}`);
  return [
    `Отзыв в App Store о проекте ${project} (${repos.join(', ') || 'репозиторий не найден'}): ${r.rating}★,`,
    `${r.nickname ?? 'без имени'}, ${r.territory ?? 'страна неизвестна'}, ${r.createdAt.toISOString().slice(0, 10)}.`,
    '',
    ...quote,
    '',
    'Разбери его и запиши задачу в docs/backlog/ репозитория проекта по стандарту Warehouse: что не так',
    'или чего просят, «Зачем» со ссылкой на этот отзыв (текст своими словами), «Готово, когда».',
    'Если такая задача уже есть — допиши в её заметки, что об этом пишут в отзывах. Ветка claude/…, PR.',
    'Если что-то осталось за владельцем, перечисли его шаги списком в конце сообщения.',
  ].join('\n');
}
