import { handleCapture } from '@/lib/api/capture';
import { ownerDeps } from '@/lib/api/owner-deps';

// The owner's note from the site: written into a repository's backlog as an idea.
export async function POST(req: Request): Promise<Response> {
  return handleCapture(req, ownerDeps(req));
}
