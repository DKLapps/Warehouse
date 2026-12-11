import { after } from 'next/server';
import { handleGithubWebhook } from '@/lib/api/github-webhook';
import { heartbeat } from '@/lib/runtime';
import { getStore } from '@/lib/store/db';

export async function POST(req: Request): Promise<Response> {
  const res = await handleGithubWebhook(req, {
    store: getStore(),
    now: new Date(),
    secret: process.env.GITHUB_WEBHOOK_SECRET ?? '',
    // Only after a delivery that already woke the database: ignored ones must let it sleep.
    onStored: () => after(heartbeat),
  });
  return res;
}
