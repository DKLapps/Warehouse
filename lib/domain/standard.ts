/**
 * Whether a project keeps to the standard (`standard/`), as far as a service can see it without a
 * checkout: the CI copy of `standard.yml`, its last lint of the docs, the rules block in
 * CLAUDE.md, the passport, and the tasks in which an audit recorded a departure from a rule. The
 * rules marked «аудит» need an agent; the audit (`standard/guides/audit.md`) writes what it finds
 * as such tasks, so they show up here. Pure: `GithubApp.syncDocs` gathers the facts.
 */
import type { BacklogView, TaskRow } from './backlog';
import type { Project, Repo } from './types';

/** The prefixes of the guidelines (`standard/guides/README.md`). */
const RULE = /\b(?:PRJ|DOC|SES|CI|SEC|REL|DES|AUD)-\d+\b/g;

/** The repository the standard lives in. */
export const STANDARD_REPO = 'DKLapps/Warehouse';

export const BLOCK_START = '<!-- warehouse:standard:start -->';
export const BLOCK_END = '<!-- warehouse:standard:end -->';

export interface RunResult {
  state: 'success' | 'failure' | 'none';
  url: string | null;
  at: string | null;
}

/** What the service last saw in one repository. */
export interface RepoStandard {
  checkedAt: string;
  /** `.github/workflows/standard.yml` against Warehouse's `standard/workflow.yml`. */
  workflow: 'current' | 'outdated' | 'missing';
  /** The newest finished push run of the workflow on the default branch: the docs lint. */
  lint: RunResult;
  /** The newest finished scheduled or manual run: it rewrites the rules block. */
  sync: RunResult;
  block: 'present' | 'missing' | 'broken';
  /** The CLAUDE.md the block was read from; the next check reads it again only when it changes. */
  claudeSha: string | null;
  /** The date of the newest audit summary (`docs/archive/audit-<date>.md`), where there is one. */
  lastAudit: string | null;
}

export type CheckId = 'passport' | 'checked' | 'workflow' | 'lint' | 'block';

export interface StandardCheck {
  id: CheckId;
  repo: string | null;
  label: string;
  /** null: not known yet. */
  ok: boolean | null;
  /** What to do when it fails, or why it is not known. */
  fix: string | null;
  url: string | null;
}

export interface Deviation {
  repo: string;
  id: string;
  title: string;
  url: string;
  rules: string[];
}

export interface StandardReport {
  state: 'ok' | 'issues' | 'unknown';
  checks: StandardCheck[];
  deviations: Deviation[];
  /** Failed checks and recorded departures. */
  issues: number;
  checkedAt: string | null;
}

export function rulesCited(text: string): string[] {
  return [...new Set(text.match(RULE) ?? [])];
}

export function blockState(claudeMd: string): RepoStandard['block'] {
  const starts = claudeMd.split(BLOCK_START).length - 1;
  const ends = claudeMd.split(BLOCK_END).length - 1;
  if (starts === 0 && ends === 0) return 'missing';
  if (starts !== 1 || ends !== 1 || claudeMd.indexOf(BLOCK_START) > claudeMd.indexOf(BLOCK_END)) return 'broken';
  return 'present';
}

interface RawRun {
  event: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
}

/** From the workflow's runs, newest first: the last lint (push) and the last block refresh. */
export function pickRuns(runs: RawRun[]): { lint: RunResult; sync: RunResult } {
  const result = (events: string[]): RunResult => {
    const r = runs.find((x) => events.includes(x.event) && x.status === 'completed' && x.conclusion !== 'cancelled' && x.conclusion !== 'skipped');
    if (!r) return { state: 'none', url: null, at: null };
    return { state: r.conclusion === 'success' ? 'success' : 'failure', url: r.html_url, at: r.created_at };
  };
  return { lint: result(['push']), sync: result(['schedule', 'workflow_dispatch']) };
}

const COPY = 'standard/workflow.yml из Warehouse';

function repoChecks(repo: string, s: RepoStandard | null, standardRepo: string): StandardCheck[] {
  if (!s) {
    return [{ id: 'checked', repo, label: 'Проверка репозитория', ok: null, fix: 'сервис ещё не проверял его: проверка идёт раз в полчаса', url: null }];
  }
  const out: StandardCheck[] = [];
  if (repo !== standardRepo) {
    out.push({
      id: 'workflow',
      repo,
      label: 'Проверка стандарта в CI (standard.yml)',
      ok: s.workflow === 'current',
      fix:
        s.workflow === 'missing'
          ? `Скопировать ${COPY} в .github/workflows/standard.yml`
          : s.workflow === 'outdated'
            ? `Заменить .github/workflows/standard.yml свежей копией ${COPY}`
            : null,
      url: null,
    });
  }
  const noWorkflow = s.workflow === 'missing';
  out.push({
    id: 'lint',
    repo,
    label: 'Документы проходят lint.py',
    ok: noWorkflow || s.lint.state === 'none' ? null : s.lint.state === 'success',
    fix: noWorkflow
      ? 'проверять нечем, пока нет standard.yml'
      : s.lint.state === 'none'
        ? 'прогона на основной ветке ещё не было'
        : s.lint.state === 'failure'
          ? 'Открыть прогон Standard и поправить то, что назвал lint.py'
          : null,
    url: s.lint.url,
  });
  const block: StandardCheck = { id: 'block', repo, label: 'Блок правил в CLAUDE.md', ok: true, fix: null, url: null };
  if (s.block === 'missing') {
    block.ok = false;
    block.fix = 'Запустить Actions → Standard → Run workflow на основной ветке: он допишет блок';
  } else if (s.block === 'broken') {
    block.ok = false;
    block.fix = `Метки блока сломаны: оставить в CLAUDE.md одну пару ${BLOCK_START} … ${BLOCK_END}`;
  } else if (s.sync.state === 'failure') {
    block.ok = false;
    block.fix = 'Блок не обновляется: открыть упавший прогон Standard';
    block.url = s.sync.url;
  } else if (s.sync.state === 'none') {
    block.ok = noWorkflow ? null : true;
    block.fix = noWorkflow ? 'обновлять его нечем, пока нет standard.yml' : null;
  } else {
    block.url = s.sync.url;
  }
  out.push(block);
  return out;
}

/**
 * One of several repositories of a project that has neither the workflow nor a CLAUDE.md (assets,
 * a site's images): it holds no work of its own, so the standard does not ask anything of it.
 */
const satellite = (s: RepoStandard | null, repos: number) => repos > 1 && !!s && s.workflow === 'missing' && s.claudeSha === null;

export function standardReport(input: {
  repos: { fullName: string; defaultBranch: string; standard: RepoStandard | null }[];
  hasPassport: boolean;
  tasks: TaskRow[];
  /** The repository the standard lives in: its own workflow is not a copy. */
  standardRepo: string;
}): StandardReport {
  const checks: StandardCheck[] = [
    {
      id: 'passport',
      repo: null,
      label: 'Паспорт docs/project.md',
      ok: input.hasPassport,
      fix: input.hasPassport ? null : 'Заполнить docs/project.md по шаблону standard/template/ из Warehouse',
      url: null,
    },
    ...input.repos.filter((r) => !satellite(r.standard, input.repos.length)).flatMap((r) => repoChecks(r.fullName, r.standard, input.standardRepo)),
  ];
  const deviations = input.tasks
    .filter((t) => t.status !== 'idea')
    .map((t) => ({ repo: t.repo, id: t.id, title: t.title, url: t.url, rules: rulesCited(`${t.title}\n${t.body}`) }))
    .filter((d) => d.rules.length > 0);
  const failed = checks.filter((c) => c.ok === false).length;
  const known = input.repos.some((r) => r.standard);
  const checked = input.repos.map((r) => r.standard?.checkedAt).filter((x): x is string => !!x).sort();
  return {
    state: failed + deviations.length > 0 ? 'issues' : known ? 'ok' : 'unknown',
    checks,
    deviations,
    issues: failed + deviations.length,
    checkedAt: checked[0] ?? null,
  };
}

/** What a Claude session is told to bring a project to the standard. */
export function standardPrompt(project: string, repos: string[], report: StandardReport): string {
  const failing = report.checks
    .filter((c) => c.ok === false)
    .map((c) => `- ${c.label}${c.repo && repos.length > 1 ? ` (${c.repo})` : ''}: ${c.fix ?? ''}${c.url ? ` ${c.url}` : ''}`);
  const tasks = report.deviations.map((d) => `- ${d.id} (${d.rules.join(', ')}): ${d.title}`);
  return [
    `Приведи проект ${project} (${repos.join(', ')}) к стандарту Warehouse.`,
    'Правила — гайдлайны standard/guides/ репозитория DKLapps/Warehouse; документы проверяет',
    'python3 -I <Warehouse>/standard/lint.py --root .',
    '',
    ...(failing.length > 0 ? ['Что не так по проверкам сервиса:', ...failing, ''] : []),
    ...(tasks.length > 0 ? ['Отступления, записанные задачами в docs/backlog/ (возьми их по очереди, каждая по DoR):', ...tasks, ''] : []),
    'Работай по стандарту: ветка claude/…, задача в docs/backlog/ со статусом in-progress, PR с зелёным CI.',
    'Если что-то нельзя без владельца (секрет, решение), запиши задачу с needs-owner и иди дальше.',
    'Если что-то осталось за владельцем, перечисли его шаги списком в конце сообщения.',
  ].join('\n');
}

/** What a Claude session is told to run an audit of every project. */
export const AUDIT_PROMPT = [
  'Проведи аудит всех проектов владельца по гайдлайнам Warehouse: порядок — standard/guides/audit.md',
  'в DKLapps/Warehouse. Отступления проектов — задачи в их docs/backlog/ со ссылкой на номер правила,',
  'устаревшие правила — предложения задачами в Warehouse, сводка — docs/archive/audit-<дата>.md.',
  'Если что-то осталось за владельцем, перечисли его шаги списком в конце сообщения.',
].join('\n');

export interface StandardSummary {
  byProject: Record<string, StandardReport>;
  /** The newest audit summary any repository holds. */
  lastAudit: string | null;
}

/** A report for every project that has repositories, and the date of the last audit. */
export function standardSummary(
  projects: Project[],
  repos: Repo[],
  states: { repo: string; standard: RepoStandard | null }[],
  view: BacklogView,
  standardRepo: string = STANDARD_REPO,
): StandardSummary {
  const of = new Map(states.map((s) => [s.repo, s.standard]));
  const byProject: Record<string, StandardReport> = {};
  for (const p of projects) {
    const mine = repos.filter((r) => r.projectId === p.id);
    if (mine.length === 0) continue;
    const docs = view.projects.find((x) => x.id === p.id);
    byProject[p.id] = standardReport({
      repos: mine.map((r) => ({ fullName: r.fullName, defaultBranch: r.defaultBranch, standard: of.get(r.fullName) ?? null })),
      hasPassport: !!docs?.passport,
      tasks: docs?.tasks ?? [],
      standardRepo,
    });
  }
  const audits = states.map((s) => s.standard?.lastAudit).filter((x): x is string => !!x).sort();
  return { byProject, lastAudit: audits.at(-1) ?? null };
}
