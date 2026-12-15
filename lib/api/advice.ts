import { adviceProducts, advicePrompt, adviceReviews, adviceSpan, cleanAdvice, isAdviceDue } from '@/lib/domain/advice';
import type { AdviceAnswer } from '@/lib/advice/claude';
import { loadWeekProducts } from './week';
import type { Store } from '@/lib/store/store';

export type AskAdvice = (prompt: string) => Promise<AdviceAnswer | null>;

/**
 * Friday: asks Claude for the week's promotion tips once and keeps them in settings, where «Бизнес»
 * and the Friday message read them. Returns a status for the tick's answer: no tips, no numbers.
 */
export async function collectAdvice(store: Store, now: Date, ask: AskAdvice): Promise<string> {
  const settings = await store.getSettings();
  if (!isAdviceDue(now, settings.timezone, settings.promoAdvice)) return 'not due';
  const products = adviceProducts((await loadWeekProducts(store, now)) ?? []);
  if (products.length === 0) return 'no numbers';
  const span = adviceSpan(now);
  // Taken first, so a tick that arrives meanwhile does not ask a second time.
  await store.patchSettings({ promoAdvice: { at: now, ...span, products: [] } });
  try {
    const reviews = adviceReviews(await store.listReviews({ limit: 100 }).catch(() => []), products);
    const answer = await ask(advicePrompt(products, reviews, span));
    if (!answer) return 'not configured';
    const tips = cleanAdvice(answer, products.map((p) => p.name));
    if (!tips) throw new Error('empty answer');
    await store.patchSettings({ promoAdvice: { at: now, ...span, products: tips } });
    await store.touchSource('claude_advice', now, true);
    return 'ok';
  } catch (err) {
    const note = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await store.touchSource('claude_advice', now, false, note).catch(() => {});
    return note;
  }
}
