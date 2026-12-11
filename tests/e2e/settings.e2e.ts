import { chromium, type Browser, type BrowserContext } from 'playwright';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { EMPTY_BOARD } from './fixture';
import { BASE } from './setup';

const VIEW = {
  settings: { quietStart: '23:00', quietEnd: '08:00', timezone: 'Asia/Almaty' },
  telegram: { bound: false, linkCode: { code: 'K7Q2XW9A', expiresAt: new Date(Date.now() + 600_000).toISOString() } },
  projects: [
    { id: 'p1', name: 'Tenra', repos: ['dkicekeeper/Tenra', 'dkicekeeper/tenra-assets'] },
    { id: 'p2', name: 'Baja.kz', repos: ['dkicekeeper/AutoParts4x4'] },
  ],
  sources: [
    { source: 'github_webhook', lastOkAt: new Date(Date.now() - 3 * 60_000).toISOString(), lastErrorAt: null, note: null },
    { source: 'github_resync', lastOkAt: null, lastErrorAt: new Date(Date.now() - 60_000).toISOString(), note: 'boom' },
  ],
  metrics: { trialCostLimit: 15, inDigest: true, revenuecatProjects: [{ id: 'rc1', name: 'Tenra app', projectId: null }] },
};

let browser: Browser;
let context: BrowserContext | undefined;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());
afterEach(() => context?.close());

async function open() {
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' });
  // A `__Host-` cookie cannot be stored for plain http, so the test sends it as a header instead.
  await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=x' });
  const page = await context.newPage();
  const posts: unknown[] = [];
  // The frame around every page counts from the board.
  await page.route('**/api/board', (route) => route.fulfill({ json: EMPTY_BOARD }));
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: VIEW });
    posts.push(JSON.parse(route.request().postData() ?? 'null'));
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${BASE}/settings`);
  await page.getByRole('heading', { name: 'Правила' }).waitFor();
  return { page, posts };
}

it('shows rules, the Telegram code, projects with repositories and source health', async () => {
  const { page } = await open();
  await expect(page.getByText('/start K7Q2XW9A').isVisible()).resolves.toBe(true);
  await expect(page.getByText('dkicekeeper/AutoParts4x4').isVisible()).resolves.toBe(true);
  await expect(page.getByText(/ошибка .*: boom/).isVisible()).resolves.toBe(true);
  await expect(page.getByText('успешно ни разу').first().isVisible()).resolves.toBe(true);
  // Sessions and the manager are Claude Duet's now: nothing of them is left here.
  expect(await page.getByText(/сесси|Менеджер/i).count()).toBe(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

it('saving the quiet hours posts them', async () => {
  const { page, posts } = await open();
  await page.getByLabel('Начало тихих часов').fill('22:30');
  await page.getByRole('button', { name: 'Сохранить' }).first().click();
  await expect.poll(() => posts).toEqual([{ action: 'update', settings: { quietStart: '22:30', quietEnd: '08:00' } }]);
  await page.getByText('Сохранено.').waitFor();
});

it('moving a repository posts the right action', async () => {
  const { page, posts } = await open();
  await page.getByLabel('Перенести dkicekeeper/tenra-assets в другой проект').selectOption('p2');
  await expect.poll(() => posts).toEqual([{ action: 'moveRepo', repo: 'dkicekeeper/tenra-assets', projectId: 'p2' }]);
});

it('metrics: the trial limit, the digest switch and a RevenueCat project post the right actions', async () => {
  const { page, posts } = await open();
  await page.getByLabel(/Порог цены пробного/).fill('12,5');
  await page.getByLabel('Цифры за вчера в утренней сводке').selectOption('no');
  await page.getByRole('button', { name: 'Сохранить' }).last().click();
  await page.getByLabel('Проект для Tenra app').selectOption('p1');
  await expect.poll(() => posts).toEqual([
    { action: 'update', settings: { metricsTrialCostLimit: 12.5, metricsInDigest: false } },
    { action: 'linkRevenueCat', revenuecatId: 'rc1', projectId: 'p1' },
  ]);
});
