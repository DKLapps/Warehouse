/**
 * Asks Claude for the week's promotion tips (`lib/domain/advice.ts` builds the request and checks
 * the answer). One request a week from the Friday tick: ~3k tokens in, a few thousand out, about
 * $0.1 at Opus 5.5 prices. Without ANTHROPIC_API_KEY nothing is asked.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

export const ADVICE_MODEL = 'claude-opus-5-5';

const Answer = z.object({
  products: z.array(z.object({ product: z.string(), tips: z.array(z.string()) })),
});
export type AdviceAnswer = z.infer<typeof Answer>;

const SYSTEM =
  'Ты консультант по продвижению iOS-приложений в App Store. Отвечаешь владельцу-разработчику, ' +
  'который делает всё сам: советы должны быть выполнимы одним человеком за неделю и опираться на его цифры.';

/** What failed, without the answer's text: it goes to logs and the tick's status. */
export class AdviceError extends Error {}

/** Claude's answer to the prompt, or null without a key. Throws AdviceError on a refusal or an unreadable answer. */
export async function askAdvice(prompt: string, apiKey = process.env.ANTHROPIC_API_KEY): Promise<AdviceAnswer | null> {
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey, timeout: 240_000, maxRetries: 2 });
  const res = await client.beta.messages.parse({
    model: ADVICE_MODEL,
    max_tokens: 16000,
    // On a policy decline the API reruns the request on a model it picks, in the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: betaZodOutputFormat(Answer) },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt }],
  });
  if (res.stop_reason === 'refusal') throw new AdviceError('refusal');
  if (res.stop_reason === 'max_tokens') throw new AdviceError('max_tokens');
  if (!res.parsed_output) throw new AdviceError('unparsed');
  return res.parsed_output;
}
