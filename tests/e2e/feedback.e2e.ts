import { mkdirSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FeedbackResponse } from '@/lib/api/feedback';
import { BOARD } from './fixture';
import { BASE } from './setup';

const SHOTS = process.env.E2E_SCREENSHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const r = (id: string, projectId: string, rating: number, title: string | null, body: string, status: 'new' | 'read' | 'task' = 'new') => ({
  id, app: '1', projectId, rating, title, body, nickname: 'anna', territory: 'KAZ', createdAt: '2026-12-07T10:00:00.000Z', status,
});
const FEEDBACK: FeedbackResponse = {
  reviews: [
    r('a', 'p-tenra', 1, 'Вылетает при входе', 'После обновления 2.3 приложение закрывается сразу после входа. Очень жаль, раньше всё работало.'),
    r('b', 'p-dalada', 5, 'Лучшее для рыбалки', 'Карты офлайн выручили на Капчагае.'),
    r('c', 'p-tenra', 4, null, 'Хорошо, но не хватает виджета.', 'read'),
  ],
  projects: [
    { id: 'p-tenra', name: 'Tenra', repos: ['dkicekeeper/Tenra'] },
    { id: 'p-dalada', name: 'Dalada', repos: ['dkicekeeper/Dalada'] },
  ],
  source: { configured: true, lastOkAt: '2026-12-08T06:00:00.000Z', lastErrorAt: null, note: null },
  ratings: {
    readAt: '2026-12-08T06:00:00.000Z',
    apps: [
      {
        app: '1', name: 'Tenra', projectId: 'p-tenra', average: 4.62, count: 128,
        countries: ['kz', 'ru', 'us', 'de', 'uz', 'kg', 'by'].map((country, i) => ({ country, average: i === 6 ? 2.5 : 4.7, count: 40 - i * 5 })),
      },
      { app: '2', name: 'Dalada', projectId: 'p-dalada', average: null, count: 0, countries: [] },
    ],
  },
};

let browser: Browser;
let context: BrowserContext | undefined;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());
afterEach(async () => {
  await context?.close();
  context = undefined;
});

async function signedIn(o: { width: number; height: number; dark?: boolean }, body: FeedbackResponse = FEEDBACK): Promise<{ page: Page; actions: unknown[] }> {
  context = await browser.newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.dark ? 'dark' : 'light', deviceScaleFactor: SHOTS ? 2 : 1, locale: 'ru-RU' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=x' });
  const page = await context.newPage();
  const actions: unknown[] = [];
  await page.route('**/api/board', (route) => route.fulfill({ json: BOARD }));
  await page.route('**/api/feedback', (route) => route.fulfill({ json: body }));
  await page.route('**/api/feedback/action', (route) => {
    actions.push(JSON.parse(route.request().postData() ?? 'null'));
    return route.fulfill({ status: 204 });
  });
  // Claude Desktop's link must not leave the test page.
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      w.__opened.push(this.href);
    };
    window.open = (url?: string | URL) => {
      w.__opened.push(String(url));
      return null;
    };
  });
  return { page, actions };
}

describe('feedback', () => {
  it('a stranger gets 401 from /api/feedback with not one byte', async () => {
    const res = await fetch(`${BASE}/api/feedback`);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
  });

  it.each([
    ['phone', 390, 844, false],
    ['desktop', 1280, 900, false],
    ['desktop-dark', 1280, 900, true],
  ])('shows the new reviews by project on a %s, and all of them on request', async (name, width, height, dark) => {
    const { page } = await signedIn({ width: width as number, height: height as number, dark: dark as boolean });
    await page.goto(`${BASE}/feedback`);
    await page.getByTestId('review').first().waitFor();
    expect(await page.getByTestId('feedback-count').innerText()).toBe('новых: 2');
    expect(await page.getByTestId('review').count()).toBe(2);
    expect(await page.getByTestId('review').first().innerText()).toContain('Вылетает при входе');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/feedback-${name}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Все', exact: true }).click();
    expect(await page.getByTestId('review').count()).toBe(3);
    await page.getByRole('button', { name: 'Dalada' }).click();
    expect(await page.getByTestId('review').count()).toBe(1);
  });

  it('«Прочитано» marks a review, «В задачу» hands it to Claude and marks it handed on', async () => {
    const { page, actions } = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/feedback`);
    const first = page.getByTestId('review').filter({ hasText: 'Лучшее для рыбалки' });
    await first.getByRole('button', { name: 'Прочитано' }).click();
    await expect.poll(() => actions).toEqual([{ id: 'b', action: 'read' }]);
    expect(await page.getByTestId('review').count()).toBe(1);
    await page.getByTestId('review').first().getByRole('button', { name: 'В задачу' }).click();
    await expect.poll(() => actions.length).toBe(2);
    expect(actions[1]).toEqual({ id: 'a', action: 'task' });
    const links = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
    expect(links[0]).toMatch(/^claude:\/\/code\/new\?q=/);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain('dkicekeeper/Tenra');
    expect(clip).toContain('> После обновления 2.3');
    await page.getByTestId('feedback-notice').waitFor();
    expect(await page.getByTestId('review').count()).toBe(0);
    await page.getByText('Новых отзывов нет.').waitFor();
  });

  it('says why reviews are not read when Apple refused the key', async () => {
    const refused = { ...FEEDBACK, source: { configured: true, lastOkAt: null, lastErrorAt: '2026-12-08T06:00:00.000Z', note: '1: HTTP 403, ключу нужна роль Customer Support (или App Manager)' } };
    const { page } = await signedIn({ width: 1280, height: 900 }, refused);
    await page.goto(`${BASE}/feedback`);
    expect(await page.getByTestId('feedback-source').innerText()).toContain('Customer Support');
  });

  it('shows each app’s stars, the countries with most ratings and the rest on request', async () => {
    const { page } = await signedIn({ width: 390, height: 844 }, { ...FEEDBACK, reviews: [] });
    await page.goto(`${BASE}/feedback`);
    const tenra = page.getByTestId('rating-app').first();
    await tenra.waitFor();
    expect(await tenra.getByTestId('rating-average').innerText()).toBe('★ 4,6');
    expect(await tenra.innerText()).toContain('128 оценок');
    expect(await tenra.getByTestId('rating-country').count()).toBe(5);
    expect(await tenra.getByTestId('rating-country').first().innerText()).toContain('Казахстан');
    await tenra.getByRole('button', { name: 'Все страны: 7' }).click();
    expect(await tenra.getByTestId('rating-country').count()).toBe(7);
    expect(await page.getByTestId('rating-app').nth(1).innerText()).toContain('оценок нет');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/feedback-ratings.png`, fullPage: true });
  });
});
