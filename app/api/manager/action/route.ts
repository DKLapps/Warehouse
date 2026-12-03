import { handleManagerAction } from '@/lib/api/manager';
import { ownerDeps } from '@/lib/api/owner-deps';

/** The owner approves, puts off or releases a launch. Cookie. */
export async function POST(req: Request): Promise<Response> {
  return handleManagerAction(req, ownerDeps(req));
}
