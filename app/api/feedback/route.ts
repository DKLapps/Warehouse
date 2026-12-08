import { after } from 'next/server';
import { handleFeedback } from '@/lib/api/feedback';
import { ownerDeps } from '@/lib/api/owner-deps';
import { reviewsFromEnv } from '@/lib/metrics/reviews';
import { heartbeat } from '@/lib/runtime';

// Reads the request's cookie, so it is never prerendered or cached.
export async function GET(req: Request): Promise<Response> {
  const res = await handleFeedback({ ...ownerDeps(req), configured: reviewsFromEnv() !== undefined });
  if (res.ok) after(heartbeat);
  return res;
}
