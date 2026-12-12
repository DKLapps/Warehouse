import { after } from 'next/server';
import { handleGithubWebhook } from '@/lib/api/github-webhook';
import { githubApp } from '@/lib/github/app';
import { heartbeat } from '@/lib/runtime';
import { getStore } from '@/lib/store/db';

export async function POST(req: Request): Promise<Response> {
  const res = await handleGithubWebhook(req, {
    store: getStore(),
    now: new Date(),
    secret: process.env.GITHUB_WEBHOOK_SECRET ?? '',
    // Deliveries wait in GitHub's own log; the app reads it to tell whether this one should drain it.
    github: githubApp(),
    // Only after a delivery that already woke the database: ignored and buffered ones let it sleep.
    // The heartbeat also drains the buffer.
    onStored: () => after(heartbeat),
  });
  return res;
}
