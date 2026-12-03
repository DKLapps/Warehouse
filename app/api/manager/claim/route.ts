import { handleManagerClaim } from '@/lib/api/manager';
import { getStore } from '@/lib/store/db';

/** The manager's executor (a scheduled Claude session) takes what to launch. REPORT_TOKEN. */
export async function POST(req: Request): Promise<Response> {
  return handleManagerClaim(req, { store: getStore(), now: new Date(), token: process.env.REPORT_TOKEN ?? '' });
}
