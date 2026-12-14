import { captureNote, captureReply } from '@/lib/api/capture';
import { handleTelegramWebhook } from '@/lib/api/telegram-webhook';
import { githubApp } from '@/lib/github/app';
import { getStore } from '@/lib/store/db';
import { telegramNotifier } from '@/lib/telegram/client';

export async function POST(req: Request): Promise<Response> {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? '';
  const store = getStore();
  const now = new Date();
  return handleTelegramWebhook(req, {
    store,
    now,
    secret: process.env.TELEGRAM_WEBHOOK_SECRET ?? '',
    reply: async (chatId, text) => {
      if (token) await telegramNotifier(token).send(chatId, text);
    },
    capture: async (text) => captureReply(await captureNote({ store, now, github: githubApp() }, text)),
  });
}
