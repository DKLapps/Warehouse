import { z } from 'zod';
import type { Review } from '@/lib/domain/feedback';
import { summarizeRatings, type AppRatings } from '@/lib/domain/ratings';
import type { Store } from '@/lib/store/store';

export interface FeedbackDeps {
  store: Store;
  now: Date;
  isOwner: () => Promise<boolean>;
  /** Whether the App Store Connect key is set (the environment says, not the database). */
  configured?: boolean;
}

export interface FeedbackResponse {
  reviews: (Omit<Review, 'createdAt'> & { createdAt: string })[];
  projects: { id: string; name: string; repos: string[] }[];
  source: { configured: boolean; lastOkAt: string | null; lastErrorAt: string | null; note: string | null };
  /** Stars per app, over all countries and per country; when they were last read. */
  ratings: { apps: AppRatings[]; readAt: string | null };
}

const empty = (status: number) => new Response(null, { status });

/** The «Отзывы» page: the newest reviews of every app, and how the reading goes. */
export async function handleFeedback(deps: FeedbackDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  const { store } = deps;
  // Right after a deploy the table may not exist yet (the tick creates it): the page still opens.
  const [snap, reviews, sources, ratings, apps] = await Promise.all([
    store.loadSnapshot(),
    store.listReviews().catch(() => []),
    store.getSources(),
    store.loadRatings().catch(() => []),
    store.listApps().catch(() => []),
  ]);
  const h = sources.find((s) => s.source === 'appstore_reviews');
  const body: FeedbackResponse = {
    reviews: reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    projects: snap.projects.map((p) => ({ id: p.id, name: p.name, repos: snap.repos.filter((r) => r.projectId === p.id).map((r) => r.fullName) })),
    source: {
      configured: deps.configured ?? false,
      lastOkAt: h?.lastOkAt?.toISOString() ?? null,
      lastErrorAt: h?.lastErrorAt?.toISOString() ?? null,
      note: h?.note ?? null,
    },
    ratings: {
      apps: summarizeRatings(ratings, apps),
      readAt: sources.find((s) => s.source === 'appstore_ratings')?.lastOkAt?.toISOString() ?? null,
    },
  };
  return Response.json(body, { headers: { 'cache-control': 'no-store' } });
}

const Action = z.object({ id: z.string().min(1).max(200), action: z.enum(['read', 'task', 'new']) }).strict();

/** The owner marks a review read, handed on as a task, or new again. */
export async function handleFeedbackAction(req: Request, deps: FeedbackDeps): Promise<Response> {
  if (!(await deps.isOwner())) return empty(401);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return empty(400);
  }
  const parsed = Action.safeParse(raw);
  if (!parsed.success) return empty(400);
  return empty((await deps.store.setReviewStatus(parsed.data.id, parsed.data.action)) ? 204 : 404);
}
