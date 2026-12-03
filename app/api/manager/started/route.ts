import { handleManagerStarted } from '@/lib/api/manager';
import { getStore } from '@/lib/store/db';

/** The executor says which session it started for a launch, or why it could not. REPORT_TOKEN. */
export async function POST(req: Request): Promise<Response> {
  return handleManagerStarted(req, { store: getStore(), now: new Date(), token: process.env.REPORT_TOKEN ?? '' });
}
