import { after } from 'next/server';
import { handleFeedbackAction } from '@/lib/api/feedback';
import { ownerDeps } from '@/lib/api/owner-deps';
import { heartbeat } from '@/lib/runtime';

/** The owner marks a review read, handed to a session, or new again. Cookie. */
export async function POST(req: Request): Promise<Response> {
  const res = await handleFeedbackAction(req, ownerDeps(req));
  // The review's note on the overview goes with the next tick: offer one now.
  if (res.ok) after(heartbeat);
  return res;
}
