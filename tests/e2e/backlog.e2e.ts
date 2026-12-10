import { mkdirSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildBacklogView, summarizeBacklog } from '@/lib/domain/backlog';
import { standardSummary, type RepoStandard } from '@/lib/domain/standard';
import type { ProjectDoc } from '@/lib/domain/docs';
import { BOARD } from './fixture';
import { BASE } from './setup';

const SHOTS = process.env.E2E_SCREENSHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const projects = [{ id: 'p-platina', name: 'Platina' }, { id: 'p-tenra', name: 'Tenra' }];
const repos = [
  { fullName: 'dkicekeeper/Platina', projectId: 'p-platina', defaultBranch: 'main' },
  { fullName: 'dkicekeeper/Tenra', projectId: 'p-tenra', defaultBranch: 'main' },
];
const doc = (repo: string, kind: ProjectDoc['kind'], id: string, title: string, status: string | null, fields: Record<string, unknown>, body: string): ProjectDoc => ({
  repo, kind, id, title, status, fields, body, blobSha: 's',
  path: kind === 'project' ? 'docs/project.md' : `docs/${kind === 'task' ? 'backlog' : kind === 'plan' ? 'plans' : 'decisions'}/${id}.md`,
});
const DOCS: ProjectDoc[] = [
  doc('dkicekeeper/Platina', 'project', 'project', 'Platina', 'beta', { stage: 'beta', kind: 'ios-app', links: { site: 'https://example.com/platina', testflight: true }, next: { title: '1.0 в App Store', date: new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10) } }, 'Трекер трофеев PlayStation с ИИ-наставником.\n\nСейчас: 1.0 готова к отправке в App Store.'),
  doc('dkicekeeper/Platina', 'task', '2026-11-26-app-store-submission', 'Этап 11: отправить 1.0 в App Store', 'blocked', { priority: 1, type: 'chore', size: 'm', 'needs-owner': 'шаги владельца в App Store Connect по чек-листу docs/app-store.md', updated: '2026-11-26' }, 'Зачем: страница заполнена, сборки загружены.\n\nГотово, когда:\n- версия отправлена на проверку.'),
  doc('dkicekeeper/Platina', 'task', '2026-11-26-cloudkit-production', 'Выкатить схему CloudKit в продакшен', 'ready', { priority: 2, type: 'chore', size: 's' }, 'Зачем: без схемы iCloud не сохраняет данные.'),
  doc('dkicekeeper/Platina', 'task', '2026-11-26-native-macos', 'Нативный macOS или Mac Catalyst', 'idea', { priority: 3, type: 'feature' }, 'Открытый вопрос плана приложения.'),
  doc('dkicekeeper/Platina', 'plan', '2026-11-25-platina-1.1', 'Platina 1.1 Implementation Plan', 'in-progress', { kind: 'plan', approved: '2026-11-25', tasks: ['a', 'b'] }, ''),
  doc('dkicekeeper/Platina', 'decision', '2026-11-23-less-glass', 'Стекло', 'active', { decided: '2026-11-23', by: 'owner' }, 'Решение: меньше Liquid Glass, карточки и секции серой заливкой.'),
  doc('dkicekeeper/Tenra', 'task', '2026-11-26-a-very-long-identifier-that-must-not-push-the-page-sideways', 'Сетевой секрет REPORT_TOKEN в окружении Tenra, без которого сессии этого проекта не видны на панели диспетчерской', 'blocked', { priority: 1, 'needs-owner': 'в любой сессии Tenra попросить сетевой секрет для warehouse-henna-pi.vercel.app и вставить значение' }, 'Зачем: хук молчит (SES-1).'),
  doc('dkicekeeper/Tenra', 'task', '2026-11-26-assistant-performance', 'Assistant performance', 'in-progress', { priority: 2, branch: 'claude/assistant-performance-with-a-long-branch-name-x7', pr: 170 }, 'Full-resolution photo decode on the main thread.'),
];
const VIEW = buildBacklogView(projects, repos, DOCS, new Date());
const cloudkit = VIEW.projects[0]!.tasks.find((t) => t.id === '2026-11-26-cloudkit-production')!;
const MANAGER = {
  mode: 'propose',
  limits: { daily: 2, concurrent: 2 },
  running: [
    { id: 'l1', repo: 'dkicekeeper/Tenra', taskId: '2026-11-25-x', title: 'Перенести планы в docs/plans', status: 'started', startedAt: new Date(Date.now() - 50 * 60_000).toISOString(), claimedAt: null, sessionId: 'session_01Abc' },
  ],
  held: [{ id: 'l0', repo: 'dkicekeeper/Platina', taskId: '2026-11-20-y', title: 'Обновить страницу стора', status: 'started', startedAt: new Date(Date.now() - 26 * 3600_000).toISOString(), claimedAt: null, sessionId: 'session_02Xyz' }],
  proposals: [{ task: cloudkit, approved: false, launchId: null }],
  skipped: [{ task: { ...cloudkit, id: '2026-11-26-other', title: 'Другая' }, reason: 'ждёт очередь macOS' }],
  startedToday: 1,
};
const KEPT: RepoStandard = {
  checkedAt: new Date().toISOString(),
  workflow: 'current',
  lint: { state: 'success', url: 'https://github.com/dkicekeeper/Platina/actions/runs/7', at: null },
  sync: { state: 'success', url: 'https://github.com/dkicekeeper/Platina/actions/runs/8', at: null },
  block: 'present',
  claudeSha: 'c',
  lastAudit: '2026-11-28',
};
const STANDARD = standardSummary(projects, repos, [
  { repo: 'dkicekeeper/Platina', standard: KEPT },
  { repo: 'dkicekeeper/Tenra', standard: { ...KEPT, block: 'missing', lastAudit: null } },
], VIEW, 'dkicekeeper/Warehouse');
const BACKLOG = { ...VIEW, syncedAt: new Date(Date.now() - 3 * 60_000).toISOString(), manager: MANAGER };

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

async function signedIn(o: { width?: number; height?: number; dark?: boolean; scale?: number; userAgent?: string } = {}): Promise<Page> {
  context = await browser.newContext({
    viewport: { width: o.width ?? 390, height: o.height ?? 844 },
    colorScheme: o.dark ? 'dark' : 'light',
    deviceScaleFactor: o.scale ?? 1,
    locale: 'ru-RU',
    ...(o.userAgent ? { userAgent: o.userAgent } : {}),
  });
  await context.setExtraHTTPHeaders({ cookie: '__Host-wh_session=x' });
  const page = await context.newPage();
  await page.route('**/api/backlog', (route) => route.fulfill({ json: BACKLOG }));
  await page.route('**/api/board', (route) => route.fulfill({ json: { ...BOARD, backlog: summarizeBacklog(VIEW), standard: STANDARD } }));
  return page;
}
// Links the page follows by a click of its own: recorded instead of opened.
const recordLinks = (page: Page) =>
  page.addInitScript(() => {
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
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

describe('a stranger', () => {
  it('is sent to sign-in from the backlog page', async () => {
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/backlog`);
    expect(new URL(page.url()).pathname).toBe('/login');
  });
});

describe('the backlog page', () => {
  it.each([
    ['phone', 390, 844],
    ['desktop', 1280, 800],
  ])('lists the tasks of every project on a %s without sideways scrolling', async (name, width, height) => {
    const page = await signedIn({ width, height, scale: SHOTS ? 2 : 1 });
    await page.goto(`${BASE}/backlog`);
    await page.getByRole('heading', { name: 'Задачи и планы' }).waitFor();
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(5);
    const first = page.getByTestId('task-row').first();
    expect(await first.textContent()).toContain('ждёт вас');
    expect(await first.textContent()).toContain('Нужно от вас:');
    expect(await page.getByText('прочитано 3 мин назад').isVisible()).toBe(true);
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/backlog-${name}.png`, fullPage: true });
  });

  it('filters by what waits for the owner', async () => {
    const page = await signedIn();
    await page.goto(`${BASE}/backlog`);
    await page.getByRole('button', { name: 'Ждут вас' }).click();
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(2);
    await page.getByRole('button', { name: 'Идеи' }).click();
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(1);
  });

  it('shows a project: passport, its tasks, plans and decisions, and keeps the choice in the address', async () => {
    const page = await signedIn({ scale: SHOTS ? 2 : 1 });
    await page.goto(`${BASE}/backlog`);
    await page.getByRole('button', { name: /^Platina/ }).click();
    await page.getByTestId('passport').waitFor();
    expect(await page.getByTestId('passport').textContent()).toContain('бета');
    expect(await page.getByTestId('passport').textContent()).toContain('Трекер трофеев');
    expect(await page.getByTestId('task-row').count()).toBe(3);
    expect(await page.getByRole('heading', { name: 'Планы в работе' }).isVisible()).toBe(true);
    expect(await page.getByRole('heading', { name: 'Решения' }).isVisible()).toBe(true);
    expect(new URL(page.url()).searchParams.get('project')).toBe('p-platina');
    await page.getByTestId('task-row').first().locator('summary').click();
    expect(await page.getByRole('link', { name: 'файл в GitHub' }).first().getAttribute('href')).toBe(
      'https://github.com/dkicekeeper/Platina/blob/main/docs/backlog/2026-11-26-app-store-submission.md',
    );
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/backlog-project.png`, fullPage: true });
  });

  it('follows the address when a link changes the project on the open page', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/backlog`);
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(5);
    await page.getByRole('navigation', { name: 'Проект' }).getByRole('button', { name: /Tenra/ }).click();
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(2);
    expect(new URL(page.url()).searchParams.get('project')).toBe('p-tenra');
    await page.goto(`${BASE}/backlog?project=p-platina`);
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(3);
  });

  it('opens on the project named in the address', async () => {
    const page = await signedIn();
    await page.goto(`${BASE}/backlog?project=p-tenra`);
    await page.getByTestId('passport').waitFor();
    expect(await page.getByTestId('task-row').count()).toBe(2);
    expect(await page.getByTestId('passport').textContent()).toContain('нет паспорта');
  });

  it('says so when nothing was read yet', async () => {
    const page = await signedIn();
    await page.route('**/api/backlog', (route) => route.fulfill({ json: { generatedAt: new Date().toISOString(), projects: [], ownerTasks: [], syncedAt: null } }));
    await page.goto(`${BASE}/backlog`);
    await page.getByText('Пока пусто').waitFor();
    expect(await page.getByText('репозитории ещё не прочитаны').isVisible()).toBe(true);
  });
});

describe('the overview and projects with backlog data', () => {
  it('shows the tasks that wait for the owner as their own block and links each project to its tasks', async () => {
    const page = await signedIn({ scale: SHOTS ? 2 : 1 });
    await page.goto(BASE);
    await page.getByTestId('owner-task').first().waitFor();
    expect(await page.getByTestId('owner-task').count()).toBe(2);
    expect(await page.getByTestId('attention-row').count()).toBe(4);
    await page.getByRole('tab', { name: /Задачи/ }).click();
    expect(await page.getByTestId('attention-row').count()).toBe(0);
    expect(await page.getByTestId('owner-task').count()).toBe(2);
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/board-with-backlog.png`, fullPage: true });
  });

  it('the projects page shows a row per project that opens its own page', async () => {
    const page = await signedIn({ width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    await page.goto(`${BASE}/projects`);
    const row = page.getByTestId('project-row').first();
    await row.waitFor();
    expect(await row.textContent()).toContain('бета');
    // The milestone under the name, overdue in red.
    expect(await row.getByTestId('milestone').textContent()).toContain('1.0 в App Store');
    expect(await row.getByTestId('milestone').textContent()).toContain('просрочена на 3 дн');
    expect(await row.getByTestId('release-line').textContent()).toBe('нет в App Store · 1.0 отклонена · TestFlight 1.0 (57)');
    expect(await row.getByRole('link').getAttribute('href')).toBe('/projects/p-platina');
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/projects-desktop.png`, fullPage: true });
    await row.getByRole('link').click();
    await page.getByTestId('passport').waitFor();
    expect(new URL(page.url()).pathname).toBe('/projects/p-platina');
  });

  it('a project page holds its passport, what waits there, its tasks and its sessions', async () => {
    const page = await signedIn({ width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    await page.goto(`${BASE}/projects/p-platina`);
    await page.getByTestId('passport').waitFor();
    await expect.poll(() => page.getByTestId('task-row').count()).toBe(3);
    expect(await page.getByTestId('passport').getByTestId('milestone').textContent()).toMatch(/^Веха: 1\.0 в App Store · .+ \(просрочена на 3 дн\)$/);
    // Only Platina's items, without the project chip on each.
    expect(await page.getByTestId('attention-row').count()).toBe(1);
    expect(await page.getByTestId('owner-task').count()).toBe(1);
    expect(await page.getByRole('heading', { name: 'Сессии, PR и сборки' }).isVisible()).toBe(true);
    expect(await page.getByRole('heading', { name: 'Решения' }).isVisible()).toBe(true);
    const release = await page.getByTestId('release-app').innerText();
    expect(release).toContain('App Store: ещё не вышло');
    expect(release).toContain('В пути: 1.0 отклонена');
    expect(release).toMatch(/TestFlight: 1\.0 \(57\) · загружена 3 дн назад · в main после неё 4 PR · истечёт через 5 дн/);
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/project-page.png`, fullPage: true });
  });

  it('the sidebar opens one project after another', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/projects/p-platina`);
    await page.getByTestId('passport').waitFor();
    const sidebar = page.getByRole('navigation', { name: 'Проекты' });
    await sidebar.getByRole('link', { name: /Tenra/ }).click();
    // The page it left stays in the document, hidden, ready for the way back: count what is seen.
    const seen = (id: string) => page.getByTestId(id).filter({ visible: true });
    await expect.poll(() => seen('passport').textContent()).toContain('нет паспорта');
    expect(new URL(page.url()).pathname).toBe('/projects/p-tenra');
    expect(await sidebar.getByRole('link', { name: /Tenra/ }).getAttribute('aria-current')).toBe('page');
    await expect.poll(() => seen('task-row').count()).toBe(2);
  });

  it('the projects table says how each project keeps to the standard, and when the last audit was', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await recordLinks(page);
    await page.goto(`${BASE}/projects`);
    await page.getByTestId('project-standard').first().waitFor();
    expect(await page.getByTestId('project-standard').allTextContents()).toEqual(['соблюдается', '3 замечания']);
    expect(await page.getByTestId('last-audit').textContent()).toBe('последний аудит: 2026-11-28');
    await page.getByRole('button', { name: 'Провести аудит' }).click();
    await page.getByTestId('audit-notice').waitFor();
    expect((await opened(page))[0]).toContain('claude://code/new?q=');
    expect(decodeURIComponent((await opened(page))[0]!)).toContain('standard/guides/audit.md');
  });

  it('a project page lists what fails, how to fix it, the departures, and hands it all to Claude', async () => {
    const page = await signedIn({ width: 1280, height: 900, scale: SHOTS ? 2 : 1 });
    await recordLinks(page);
    await page.goto(`${BASE}/projects/p-tenra`);
    const standard = page.getByTestId('standard');
    await standard.waitFor();
    const text = await standard.innerText();
    expect(text).toContain('есть замечания');
    expect(text).toContain('Блок правил в CLAUDE.md');
    expect(text).toContain('Run workflow');
    expect(await page.getByTestId('standard-deviations').innerText()).toContain('SES-1');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/project-standard.png`, fullPage: true });
    await standard.getByRole('button', { name: 'Поручить Claude' }).click();
    await page.getByTestId('standard-notice').waitFor();
    const prompt = decodeURIComponent((await opened(page))[0]!);
    expect(prompt).toContain('Приведи проект Tenra');
    expect(prompt).toContain('dkicekeeper/Tenra');
  });

  it('a project that keeps to the standard has nothing to hand over', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/projects/p-platina`);
    await page.getByTestId('standard').waitFor();
    expect(await page.getByTestId('standard').innerText()).toContain('соблюдается');
    expect(await page.getByRole('button', { name: 'Поручить Claude' }).count()).toBe(0);
  });

  it('says so about a project it does not know', async () => {
    const page = await signedIn();
    await page.goto(`${BASE}/projects/p-nothing`);
    await page.getByText('Такого проекта нет.').waitFor();
  });
});

describe('the manager', () => {
  const launched = async (page: Page, posts: unknown[]) => {
    await context!.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.route('**/api/manager/action', (route) => {
      posts.push(JSON.parse(route.request().postData() ?? 'null'));
      return route.fulfill({ json: { prompt: 'с сервера' } });
    });
  };

  it('shows what runs and what it proposes; «Запустить» copies the task and opens Claude Desktop with it', async () => {
    const page = await signedIn({ width: 390, height: 844, scale: SHOTS ? 2 : 1 });
    const posts: unknown[] = [];
    await recordLinks(page);
    await launched(page, posts);
    await page.goto(`${BASE}/backlog`);
    await page.getByTestId('manager').waitFor();
    expect(await page.getByTestId('manager-mode').textContent()).toContain('предлагает');
    expect(await page.getByTestId('manager-running').textContent()).toContain('Перенести планы в docs/plans');
    expect(await page.getByTestId('manager-proposal').textContent()).toContain('Выкатить схему CloudKit');
    expect(await page.getByTestId('manager-held').textContent()).toContain('ждёт вас');
    expect(await noSidewaysScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/backlog-manager.png`, fullPage: true });
    await page.getByRole('button', { name: 'Запустить' }).click();
    await expect.poll(() => posts).toEqual([{ action: 'launch', repo: 'dkicekeeper/Platina', taskId: '2026-11-26-cloudkit-production' }]);
    const links = await opened(page);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/^claude:\/\/code\/new\?q=/);
    expect(decodeURIComponent(links[0]!.split('q=')[1]!)).toContain('docs/backlog/2026-11-26-cloudkit-production.md');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('docs/backlog/2026-11-26-cloudkit-production.md');
    // The app did not take the page away: the web is offered, with the task in the clipboard.
    const web = page.getByRole('link', { name: 'Открыть Claude в браузере' });
    await web.waitFor({ timeout: 5000 });
    expect(await web.getAttribute('href')).toBe('https://claude.ai/code');
  });

  it('on a phone «Запустить» opens Claude on the web', async () => {
    const page = await signedIn({ width: 390, height: 844, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    const posts: unknown[] = [];
    await recordLinks(page);
    await launched(page, posts);
    await page.goto(`${BASE}/backlog`);
    await page.getByRole('button', { name: 'Запустить' }).click();
    await expect.poll(() => posts).toHaveLength(1);
    expect(await opened(page)).toEqual(['https://claude.ai/code']);
    await page.getByText('Задание скопировано').waitFor();
  });

  it('is not shown on a single project', async () => {
    const page = await signedIn({ width: 1280, height: 900 });
    await page.goto(`${BASE}/backlog?project=p-tenra`);
    await page.getByRole('heading', { name: 'Задачи', exact: true }).waitFor();
    expect(await page.getByTestId('manager').count()).toBe(0);
  });
});
