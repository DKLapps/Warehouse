import { mkdirSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BOARD, EMPTY_BOARD } from './fixture';
import { BASE } from './setup';

const SHOTS = process.env.E2E_SCREENSHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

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

const KPI = (value: number | null, change: number | null = null) => ({ value, change });
const USD = (amount: number) => ({ amount, currency: 'USD' });
/** Tenra's week as /api/metrics gives it, cut to what the project cards read. */
const PRODUCTS = [
  {
    projectId: 'p-tenra',
    sources: ['appstore_sales', 'revenuecat'],
    installs: KPI(42, 0.2),
    revenue: { value: USD(18.5), change: null },
    adSpend: { value: USD(12), change: null },
  },
];
const FEEDBACK = {
  reviews: [{ projectId: 'p-tenra', status: 'new' }],
  ratings: { apps: [{ app: '1', name: 'Tenra', projectId: 'p-tenra', average: 4.6, count: 12, countries: [] }] },
};

/** A browser that carries a sign-in cookie, with the data API answered from a fixture. */
async function signedIn(
  board: unknown,
  o: { width?: number; height?: number; dark?: boolean; scale?: number } = {},
): Promise<{ page: Page; posts: { url: string; body: string | null }[] }> {
  context = await browser.newContext({
    viewport: { width: o.width ?? 390, height: o.height ?? 844 },
    colorScheme: o.dark ? 'dark' : 'light',
    deviceScaleFactor: o.scale ?? 1,
    locale: 'ru-RU',
  });
  // A `__Host-` cookie cannot be stored for plain http, so the test sends it as a header instead.
  await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=x' });
  const page = await context.newPage();
  const posts: { url: string; body: string | null }[] = [];
  await page.route('**/api/board', (route) => route.fulfill({ json: board }));
  await page.route('**/api/metrics**', (route) => route.fulfill({ json: { products: PRODUCTS } }));
  await page.route('**/api/feedback', (route) => route.fulfill({ json: FEEDBACK }));
  await page.route(/\/api\/items\//, (route) => {
    posts.push({ url: new URL(route.request().url()).pathname, body: route.request().postData() });
    return route.fulfill({ status: 204 });
  });
  return { page, posts };
}

describe('a stranger', () => {
  it('visiting the board is sent to the sign-in page, which names no project', async () => {
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(BASE);
    expect(new URL(page.url()).pathname).toBe('/login');
    const html = await page.content();
    for (const word of ['Tenra', 'Dalada', 'Platina', 'DesignKit', 'Baja']) expect(html).not.toContain(word);
    expect(await page.getByRole('link', { name: 'Войти через GitHub' }).isVisible()).toBe(true);
  });

  it('is sent to sign-in from the settings page too', async () => {
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/settings`);
    expect(new URL(page.url()).pathname).toBe('/login');
  });

  it.each([
    ['GET', '/api/board'],
    ['GET', '/api/backlog'],
    ['GET', '/api/settings'],
    ['POST', '/api/settings'],
    ['POST', '/api/items/anything'],
    ['POST', '/api/capture'],
    ['POST', '/api/github/webhook'],
    ['POST', '/api/telegram/webhook'],
    ['POST', '/api/cron/tick'],
    ['GET', '/api/cron/tick'],
  ])('%s %s answers 401 with not one byte', async (method, path) => {
    const res = await fetch(`${BASE}${path}`, { method, body: method === 'POST' ? '{}' : undefined });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
  });

  it('a made-up sign-in cookie gets the empty shell and then the sign-in page, never data', async () => {
    context = await browser.newContext();
    await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=forged' });
    const page = await context.newPage();
    const shell = await (await context.request.get(BASE)).text();
    for (const word of ['Tenra', 'Dalada', 'Platina', 'Нужно от вас']) expect(shell).not.toContain(word);
    await page.goto(BASE);
    await page.waitForURL('**/login');
  });
});

describe('the owner’s overview', () => {
  it.each([
    ['phone', 390, 844],
    ['desktop', 1280, 900],
  ])('shows the numbers and what needs the owner on a %s without sideways scrolling', async (name, width, height) => {
    const { page } = await signedIn(BOARD, { width, height, scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByRole('heading', { name: /Нужно от вас/ }).waitFor();
    expect(await page.getByTestId('attention-row').count()).toBe(4);
    // A card per project, linking to its page; Tenra carries its week in the store.
    const cards = page.getByTestId('project-card');
    expect(await cards.count()).toBe(3);
    const tenra = cards.filter({ hasText: 'Tenra' });
    expect(await tenra.getAttribute('href')).toBe('/projects/p-tenra');
    await tenra.getByTestId('project-business').waitFor();
    const line = await tenra.getByTestId('project-business').innerText();
    expect(line).toContain('42');
    expect(line).toContain('4,6');
    await expect(page.getByText('отложено: 1').isVisible()).resolves.toBe(true);
    // The dispatch is gone: no queue, no builds chart, no sessions.
    expect(await page.getByTestId('queue-row').count()).toBe(0);
    expect(await page.getByTestId('mac-chart').count()).toBe(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // A sidebar on a wide screen, a tab bar at the bottom of a phone.
    const sidebar = page.getByRole('navigation', { name: 'Проекты' });
    expect(await sidebar.isVisible()).toBe(name === 'desktop');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-${name}-light.png`, fullPage: true });
  });

  it('the tabs narrow the list to releases and reviews or to tasks and the standard', async () => {
    const { page } = await signedIn(BOARD);
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    await page.getByRole('tab', { name: /Задачи и стандарт/ }).click();
    expect(await page.getByTestId('attention-row').count()).toBe(1);
    await page.getByRole('tab', { name: /Выпуски и отзывы/ }).click();
    expect(await page.getByTestId('attention-row').count()).toBe(3);
  });

  it('a row opens its details', async () => {
    const { page } = await signedIn(BOARD, { width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByTestId('attention-row').filter({ hasText: 'отклонила' }).getByRole('button').click();
    const detail = page.getByTestId('detail');
    await detail.waitFor();
    const text = await detail.innerText();
    expect(text).toContain('Platina');
    expect(text).toContain('Нужно ваше решение или действие.');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-detail-desktop.png` });
  });

  it('a watchdog note says what it means and leads to the project, under the tasks tab', async () => {
    const stalled = { id: 'w1', level: 'note', kind: 'task_stalled', project: 'Tenra', text: 'задача в работе без движения: Пейволл', ageMin: 9 * 1440, fresh: true, prUrl: null } as const;
    const { page } = await signedIn({ ...BOARD, attention: [...BOARD.attention, stalled] });
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    await page.getByRole('tab', { name: /Задачи и стандарт/ }).click();
    const row = page.getByTestId('attention-row').filter({ hasText: 'Пейволл' });
    expect(await row.innerText()).toContain('задача стоит');
    await row.getByRole('button').click();
    const detail = page.getByTestId('detail');
    await detail.waitFor();
    expect(await detail.innerText()).toContain('неделю не менялись');
    expect(await detail.getByTestId('watch-link').getAttribute('href')).toBe('/projects/p-tenra');
  });

  it('closing an item from its details posts a dismiss for it', async () => {
    const { page, posts } = await signedIn(BOARD);
    await page.goto(BASE);
    await page.getByTestId('attention-row').filter({ hasText: 'отклонила' }).getByRole('button').click();
    await page.getByTestId('detail').getByRole('button', { name: 'закрыть' }).click();
    await expect.poll(() => posts).toEqual([{ url: '/api/items/i1', body: '{"action":"dismiss"}' }]);
  });

  it('postponing offers «до завтра» and «на неделю»', async () => {
    const { page, posts } = await signedIn(BOARD, { scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByTestId('attention-row').filter({ hasText: 'ждёт выпуска' }).getByRole('button').click();
    const detail = page.getByTestId('detail');
    await detail.getByRole('button', { name: 'до завтра' }).waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-detail-phone.png` });
    await detail.getByRole('button', { name: 'на неделю' }).click();
    await expect.poll(() => posts).toEqual([{ url: '/api/items/i2', body: '{"action":"snooze","until":"week"}' }]);
  });

  it('an empty board says so and shows the source warning', async () => {
    const { page } = await signedIn(EMPTY_BOARD, { dark: true, scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByText('Сейчас от вас ничего не нужно.').waitFor();
    await expect(page.getByRole('status').filter({ hasText: 'GitHub не сверялся' }).isVisible()).resolves.toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-empty-dark.png`, fullPage: true });
  });

  it('does not poll the server while the page stays open', async () => {
    const { page } = await signedIn(BOARD);
    let loads = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/board') loads++;
    });
    await page.clock.install();
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    const first = loads;
    await page.clock.runFor(5 * 60_000);
    expect(loads).toBe(first);
  });

  it('reloads a stale page when it comes back into view, and keeps the last data with «нет связи» when the server is gone', async () => {
    const { page } = await signedIn(BOARD);
    await page.clock.install();
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    await page.unroute('**/api/board');
    await page.route('**/api/board', (route) => route.abort());
    await page.clock.fastForward(11 * 60_000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('[data-testid=freshness]:visible').getByText('нет связи').waitFor();
    expect(await page.getByTestId('attention-row').count()).toBe(4);
  });

  it('dark theme on a phone', async () => {
    const { page } = await signedIn(BOARD, { dark: true, scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    // The theme's own dark background, whatever notation the browser reports it in: paint it and look.
    const [r, g, b] = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    });
    expect(Math.max(r!, g!, b!)).toBeLessThan(40);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-phone-dark.png`, fullPage: true });
  });

  it('dark theme on a desktop', async () => {
    const { page } = await signedIn(BOARD, { dark: true, width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByTestId('attention-row').first().waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview-desktop-dark.png`, fullPage: true });
  });
});

describe('writing a task or an idea down', () => {
  it('the form sends the text and the project, and links the file it became', async () => {
    const { page } = await signedIn(BOARD, { width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    const sent: unknown[] = [];
    await page.route('**/api/capture', (route) => {
      sent.push(JSON.parse(route.request().postData() ?? 'null'));
      return route.fulfill({
        status: 201,
        json: { ok: true, url: 'https://github.com/DKLapps/Tenra/blob/main/docs/backlog/2026-12-14-vidzhet-balansa.md', title: 'Виджет баланса', project: 'Tenra' },
      });
    });
    await page.goto(BASE);
    await page.getByTestId('capture-open').click();
    await page.getByTestId('capture-project').selectOption({ label: 'Tenra' });
    await page.getByTestId('capture-text').fill('Виджет баланса\nНа главном экране');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/capture-form.png` });
    await page.getByTestId('capture-send').click();
    await page.getByTestId('capture-outcome').waitFor();
    expect(sent).toEqual([{ text: 'Виджет баланса\nНа главном экране', projectId: 'p-tenra' }]);
    expect(await page.getByTestId('capture-outcome').textContent()).toContain('Записано в Tenra');
    expect(await page.getByTestId('capture-text').inputValue()).toBe('');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/capture-done.png` });
  });

  it('without the right to write it says which right the app needs', async () => {
    const { page } = await signedIn(BOARD);
    await page.route('**/api/capture', (route) => route.fulfill({ status: 403, json: { ok: false, reason: 'denied' } }));
    await page.goto(BASE);
    await page.getByTestId('capture-open').click();
    await page.getByTestId('capture-text').fill('Идея');
    await page.getByTestId('capture-send').click();
    expect(await page.getByTestId('capture-outcome').textContent()).toContain('Contents: Read and write');
  });
});
