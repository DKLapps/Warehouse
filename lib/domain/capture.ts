/**
 * A task or an idea the owner writes down on the site or to the bot: what it says, which project
 * it is for, and the file it becomes in that project's `docs/backlog/` (status `idea`, DOC-8).
 */

export interface Capture {
  /** Null: no project yet, the idea waits in Warehouse. */
  projectId: string | null;
  title: string;
  body: string;
}

const TITLE_MAX = 120;

/**
 * The first line is the title, the rest the text. `Tenra: …` puts it in the project of that name;
 * a project picked on the site wins over the text.
 */
export function parseCapture(text: string, projects: { id: string; name: string }[], chosen?: string | null): Capture | null {
  let rest = text.replace(/\r\n?/g, '\n').trim();
  let projectId = chosen ?? null;
  if (!chosen) {
    const m = /^([^:\n]{1,60}):/.exec(rest);
    const named = m && projects.find((p) => p.name.toLowerCase() === (m[1] as string).trim().toLowerCase());
    if (named && m) {
      projectId = named.id;
      rest = rest.slice(m[0].length).trim();
    }
  }
  if (!rest) return null;
  const [first = '', ...others] = rest.split('\n');
  let title = first.trim();
  if (Array.from(title).length > TITLE_MAX) title = `${Array.from(title).slice(0, TITLE_MAX - 1).join('').trimEnd()}…`;
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return { projectId, title, body: others.join('\n').trim() };
}

const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u',
  ү: 'u', һ: 'h', і: 'i',
};

const WORDS = 3;
const SLUG_MAX = 40;

/** `docs/backlog/` file name: the date and up to three words of the title in latin letters (DOC-4). */
export function captureName(title: string, today: string, taken: string[]): string {
  const latin = Array.from(title.toLowerCase())
    .map((c) => LATIN[c] ?? c)
    .join('');
  const words = latin.split(/[^a-z0-9]+/).filter(Boolean).slice(0, WORDS);
  let slug = words.join('-').slice(0, SLUG_MAX).replace(/-+$/, '') || 'idea';
  const busy = new Set(taken);
  const base = `${today}-${slug}`;
  for (let n = 2; busy.has(`${today}-${slug}.md`); n++) slug = `${base.slice(today.length + 1)}-${n}`;
  return `${today}-${slug}.md`;
}

/** The file: a header the standard reads, the title, and the text with no line that could pass for a header. */
export function captureFile(c: Capture, today: string): string {
  const body = c.body
    .split('\n')
    .map((l) => (/^-{3,}\s*$/.test(l) ? '* * *' : l))
    .join('\n');
  return ['---', 'status: idea', 'type: feature', `created: ${today}`, `updated: ${today}`, '---', `# ${c.title}`, '', ...(body ? [body, ''] : [])].join('\n');
}

/** Where ideas with no project wait. */
export const INBOX_REPO = { fullName: 'DKLapps/Warehouse', branch: 'main' };

/**
 * The repository a project's backlog lives in: the one with its passport (docs/project.md), or its
 * only repository. Null when the project has none, or several and no passport to choose by.
 */
export function captureRepo(
  projectId: string | null,
  repos: { fullName: string; projectId: string; defaultBranch: string }[],
  docs: { repo: string; kind: string }[],
): { fullName: string; branch: string } | null {
  if (projectId === null) return INBOX_REPO;
  const mine = repos.filter((r) => r.projectId === projectId);
  const withPassport = mine.filter((r) => docs.some((d) => d.kind === 'project' && d.repo === r.fullName));
  const pick = withPassport.length === 1 ? withPassport[0] : mine.length === 1 ? mine[0] : undefined;
  return pick ? { fullName: pick.fullName, branch: pick.defaultBranch } : null;
}

/** The date in the owner's time zone, as file names and headers carry it. */
export function localDay(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
