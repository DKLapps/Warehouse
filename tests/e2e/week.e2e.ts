import { mkdirSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { WeekReport } from '@/lib/domain/week';
import { BOARD } from './fixture';
import { BASE } from './setup';

const SHOTS = process.env.E2E_SCREENSHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const WEEK: WeekReport = {
  from: '2026-11-28',
  to: '2026-12-05',
  totals: { merged: 3, done: 2, dropped: 1 },
  projects: [
    {
      id: 'p-tenra',
      name: 'Tenra',
      merged: [{ repo: 'dkicekeeper/Tenra', number: 210, title: 'Paywall gates', url: 'https://github.com/dkicekeeper/Tenra/pull/210' }],
      closed: [
        { repo: 'dkicekeeper/Tenra', id: '2026-11-20-paywall', title: 'Пейволл в онбординге', status: 'done', pr: 210, url: 'https://github.com/dkicekeeper/Tenra/blob/main/docs/archive/backlog/2026-11-20-paywall.md' },
        { repo: 'dkicekeeper/Tenra', id: '2026-11-21-old', title: 'Старая идея', status: 'dropped', pr: null, url: 'https://github.com/dkicekeeper/Tenra/blob/main/docs/archive/backlog/2026-11-21-old.md' },
      ],
    },
    { id: 'p-dalada', name: 'Dalada', merged: [{ repo: 'dkicekeeper/Dalada', number: 88, title: 'Build on Xcode 27', url: 'https://github.com/dkicekeeper/Dalada/pull/88' }], closed: [] },
  ],
  stalled: [{ project: 'Platina', text: 'задача в работе без движения: Карточки в чате', days: 9 }],
  waiting: [{ project: 'Baja.kz', text: 'PR #13 и #14 — решения по расхождениям в админке', days: 13, url: null }],
  standard: { ok: 4, issues: [{ project: 'Dalada', issues: 1 }], lastAudit: '2026-11-20' },
  metrics: ['Tenra: 84 установки (+12 %), 6 пробных (−14 %), выручка $41,20 (+5 %)'],
  releases: [{ project: 'Tenra', lines: ['вышла в App Store: Tenra 1.5', 'TestFlight: 2 сборки, последняя 1.6 (46)'] }],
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

async function signedIn(o: { width: number; height: number; dark?: boolean }): Promise<Page> {
  context = await browser.newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.dark ? 'dark' : 'light', deviceScaleFactor: SHOTS ? 2 : 1, locale: 'ru-RU' });
  await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=x' });
  const page = await context.newPage();
  await page.route('**/api/board', (route) => route.fulfill({ json: BOARD }));
  await page.route('**/api/week', (route) => route.fulfill({ json: WEEK }));
  return page;
}

describe('week', () => {
  it('a stranger gets 401 from /api/week with not one byte', async () => {
    const res = await fetch(`${BASE}/api/week`);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('');
  });

  it.each([
    ['phone', 390, 844, false],
    ['desktop', 1280, 900, false],
    ['desktop-dark', 1280, 900, true],
  ])('shows what got done, what stalled, what waits, the standard and the numbers on a %s', async (name, width, height, dark) => {
    const page = await signedIn({ width: width as number, height: height as number, dark: dark as boolean });
    await page.goto(`${BASE}/week`);
    await page.getByTestId('week-project').first().waitFor();
    expect(await page.getByTestId('week-span').innerText()).toContain('28 нояб. – 5 дек.');
    expect(await page.getByTestId('week-totals').innerText()).toMatch(/Смержено PR\s*3/);
    expect(await page.getByTestId('week-project').count()).toBe(2);
    const tenra = await page.getByTestId('week-project').first().innerText();
    expect(tenra).toContain('Пейволл в онбординге');
    expect(tenra).toContain('сделана');
    expect(tenra).toContain('#210 Paywall gates');
    const text = await page.locator('main').innerText();
    expect(text).toContain('Карточки в чате');
    expect(text).toContain('13 дн');
    expect(text).toContain('Dalada: 1 замечание');
    expect(text).toContain('выручка $41,20');
    expect(await page.getByTestId('week-release').innerText()).toContain('вышла в App Store: Tenra 1.5');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/week-${name}.png`, fullPage: true });
  });

  it('the overview leads to the week', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/`);
    await page.getByTestId('week-link').filter({ visible: true }).click();
    await page.waitForURL(`${BASE}/week`);
    await page.getByTestId('week-project').first().waitFor();
  });
});
