import { after } from 'next/server';
import { ownerDeps } from '@/lib/api/owner-deps';
import { handleWeek } from '@/lib/api/week';
import { heartbeat } from '@/lib/runtime';

// Reads the request's cookie, so it is never prerendered or cached.
export async function GET(req: Request): Promise<Response> {
  const res = await handleWeek(ownerDeps(req));
  if (res.ok) after(heartbeat);
  return res;
}
