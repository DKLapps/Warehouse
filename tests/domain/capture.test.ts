import { describe, expect, it } from 'vitest';
import { captureFile, captureName, captureRepo, localDay, parseCapture } from '@/lib/domain/capture';
import { parseDoc } from '@/lib/domain/docs';

const PROJECTS = [
  { id: 'p-tenra', name: 'Tenra' },
  { id: 'p-baja', name: 'Baja.kz' },
];

describe('reading what the owner wrote', () => {
  it('takes the first line as the title and the rest as the text', () => {
    expect(parseCapture('Экспорт в CSV\nЧтобы считать расходы в таблице.\n\nИ по месяцам.', PROJECTS)).toEqual({
      projectId: null,
      title: 'Экспорт в CSV',
      body: 'Чтобы считать расходы в таблице.\n\nИ по месяцам.',
    });
  });

  it('puts it in a project named before a colon, whatever the case', () => {
    expect(parseCapture('tenra: виджет баланса', PROJECTS)).toEqual({ projectId: 'p-tenra', title: 'Виджет баланса', body: '' });
    expect(parseCapture('Baja.kz:  новый тариф', PROJECTS)?.projectId).toBe('p-baja');
  });

  it('keeps a colon that names no project as part of the title', () => {
    expect(parseCapture('Идея: подписка на год', PROJECTS)).toEqual({ projectId: null, title: 'Идея: подписка на год', body: '' });
  });

  it('a chosen project wins over the text', () => {
    expect(parseCapture('Tenra: виджет', PROJECTS, 'p-baja')).toEqual({ projectId: 'p-baja', title: 'Tenra: виджет', body: '' });
  });

  it('has nothing to write from blank text, and cuts a very long title', () => {
    expect(parseCapture('  \n ', PROJECTS)).toBeNull();
    expect(parseCapture('Tenra:   ', PROJECTS)).toBeNull();
    const long = parseCapture('а'.repeat(300), PROJECTS);
    expect(long?.title.length).toBeLessThanOrEqual(120);
  });
});

describe('the file name', () => {
  it('is the date and the title in latin letters', () => {
    expect(captureName('Виджет баланса на экране', '2026-12-14', [])).toBe('2026-12-14-vidzhet-balansa-na.md');
    expect(captureName('Export to CSV!', '2026-12-14', [])).toBe('2026-12-14-export-to-csv.md');
  });

  it('gets a number when the name is taken, and a word when the title has no letters', () => {
    expect(captureName('Export', '2026-12-14', ['2026-12-14-export.md'])).toBe('2026-12-14-export-2.md');
    expect(captureName('Export', '2026-12-14', ['2026-12-14-export.md', '2026-12-14-export-2.md'])).toBe('2026-12-14-export-3.md');
    expect(captureName('!!! ???', '2026-12-14', [])).toBe('2026-12-14-idea.md');
  });
});

describe('the file', () => {
  it('is an idea the standard reads', () => {
    const text = captureFile({ projectId: null, title: 'Экспорт в CSV', body: 'Чтобы считать расходы.' }, '2026-12-14');
    expect(text).toBe('---\nstatus: idea\ntype: feature\ncreated: 2026-12-14\nupdated: 2026-12-14\n---\n# Экспорт в CSV\n\nЧтобы считать расходы.\n');
    const doc = parseDoc('DKLapps/Tenra', 'docs/backlog/2026-12-14-eksport-v-csv.md', 'sha', text);
    expect(doc).toMatchObject({ kind: 'task', status: 'idea', title: 'Экспорт в CSV', body: 'Чтобы считать расходы.' });
  });

  it('cannot open a second header with a line of dashes in the text', () => {
    const text = captureFile({ projectId: null, title: 'A', body: '---\nstatus: done' }, '2026-12-14');
    expect(text.split('\n').filter((l) => l === '---')).toHaveLength(2);
  });
});

describe('where it goes', () => {
  const repos = [
    { fullName: 'DKLapps/tenra-assets', projectId: 'p-tenra', defaultBranch: 'main' },
    { fullName: 'DKLapps/Tenra', projectId: 'p-tenra', defaultBranch: 'main' },
    { fullName: 'DKLapps/Baja', projectId: 'p-baja', defaultBranch: 'master' },
  ];
  const passports = [{ repo: 'DKLapps/Tenra', kind: 'project' }];

  it('is the project repository that carries the passport', () => {
    expect(captureRepo('p-tenra', repos, passports)).toEqual({ fullName: 'DKLapps/Tenra', branch: 'main' });
  });
  it('is the only repository when no passport says', () => {
    expect(captureRepo('p-baja', repos, passports)).toEqual({ fullName: 'DKLapps/Baja', branch: 'master' });
  });
  it('is Warehouse without a project, and nowhere for a project with no repository', () => {
    expect(captureRepo(null, repos, passports)).toEqual({ fullName: 'DKLapps/Warehouse', branch: 'main' });
    expect(captureRepo('p-gone', repos, passports)).toBeNull();
  });
  it('is ambiguous between two repositories with no passport', () => {
    expect(captureRepo('p-tenra', repos, [])).toBeNull();
  });
});

describe('the day', () => {
  it('is the owner’s calendar day', () => {
    expect(localDay(new Date('2026-12-14T20:30:00Z'), 'Asia/Almaty')).toBe('2026-12-15');
    expect(localDay(new Date('2026-12-14T20:30:00Z'), 'UTC')).toBe('2026-12-14');
  });
});
