import { describe, expect, it } from 'vitest';
import {
  STATE_LABEL,
  releaseBoard,
  matchApps,
  parseApps,
  parseBuilds,
  parseVersions,
  releaseAlerts,
  releaseSummaries,
  weekReleaseLines,
  type AppBuild,
  type AppRecord,
  type AppVersion,
  shortAppNames,
} from '@/lib/domain/releases';
import type { PullRequest } from '@/lib/domain/types';

const NOW = new Date('2026-12-08T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

const app = (over: Partial<AppRecord> = {}): AppRecord => ({ id: '100', name: 'Tenra', bundleId: 'kz.tenra.app', projectId: 'p-tenra', ...over });
const version = (over: Partial<AppVersion> = {}): AppVersion => ({
  id: 'v1', app: '100', version: '1.4', state: 'READY_FOR_SALE', platform: 'IOS', createdAt: ago(40),
  buildNumber: '40', buildUploadedAt: ago(30), stateSince: null, ...over,
});
const build = (over: Partial<AppBuild> = {}): AppBuild => ({
  id: 'b1', app: '100', number: '40', version: '1.4', uploadedAt: ago(30), processing: 'VALID', expired: false, expiresAt: new Date(ago(30).getTime() + 90 * DAY), ...over,
});
const pr = (number: number, mergedDaysAgo: number, repo = 'dkicekeeper/Tenra'): PullRequest => ({
  repo, number, title: `PR ${number}`, branch: `b${number}`, headSha: 's', state: 'merged', draft: false, mergeable: null,
  checks: 'success' as PullRequest['checks'], openedAt: ago(mergedDaysAgo + 1), updatedAt: ago(mergedDaysAgo), sessionId: null,
});
const repos = [{ fullName: 'dkicekeeper/Tenra', projectId: 'p-tenra' }, { fullName: 'dkicekeeper/Platina', projectId: 'p-platina' }];
const projects = [{ id: 'p-tenra', name: 'Tenra' }, { id: 'p-platina', name: 'Platina' }, { id: 'p-dk', name: 'DesignKit' }];

describe('reading App Store Connect', () => {
  it('reads apps, versions with their build, and builds with their version; skips what is malformed', () => {
    expect(
      parseApps({ data: [{ type: 'apps', id: '1', attributes: { name: 'Tenra', bundleId: 'kz.tenra' } }, { type: 'apps', id: 2 }, { type: 'x', id: '3' }] }),
    ).toEqual([{ id: '1', name: 'Tenra', bundleId: 'kz.tenra' }]);

    const versions = parseVersions(
      {
        data: [
          { type: 'appStoreVersions', id: 'v2', attributes: { versionString: '1.5', appVersionState: 'IN_REVIEW', appStoreState: 'WAITING_FOR_REVIEW', platform: 'IOS', createdDate: '2026-12-01T00:00:00Z' }, relationships: { build: { data: { type: 'builds', id: 'b2' } } } },
          { type: 'appStoreVersions', id: 'v1', attributes: { versionString: '1.4', appStoreState: 'READY_FOR_SALE', platform: 'IOS', createdDate: '2026-11-01T00:00:00Z' }, relationships: { build: { data: null } } },
          { type: 'appStoreVersions', id: 'v0', attributes: { versionString: '1.3' } },
        ],
        included: [{ type: 'builds', id: 'b2', attributes: { version: '44', uploadedDate: '2026-11-30T10:00:00Z' } }],
      },
      '100',
    );
    expect(versions).toEqual([
      { id: 'v2', app: '100', version: '1.5', state: 'IN_REVIEW', platform: 'IOS', createdAt: new Date('2026-12-01T00:00:00Z'), buildNumber: '44', buildUploadedAt: new Date('2026-11-30T10:00:00Z') },
      { id: 'v1', app: '100', version: '1.4', state: 'READY_FOR_SALE', platform: 'IOS', createdAt: new Date('2026-11-01T00:00:00Z'), buildNumber: null, buildUploadedAt: null },
    ]);

    expect(
      parseBuilds(
        {
          data: [
            { type: 'builds', id: 'b2', attributes: { version: '44', uploadedDate: '2026-11-30T10:00:00Z', processingState: 'VALID', expired: false, expirationDate: '2027-02-28T10:00:00Z' }, relationships: { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'pr1' } } } },
            { type: 'builds', id: 'b1', attributes: { version: '43' } },
          ],
          included: [{ type: 'preReleaseVersions', id: 'pr1', attributes: { version: '1.5' } }],
        },
        '100',
      ),
    ).toEqual([
      { id: 'b2', app: '100', number: '44', version: '1.5', uploadedAt: new Date('2026-11-30T10:00:00Z'), processing: 'VALID', expired: false, expiresAt: new Date('2027-02-28T10:00:00Z') },
    ]);
    expect(parseVersions({ nope: 1 }, '1')).toEqual([]);
  });

  it('gives every state a Russian label', () => {
    expect(STATE_LABEL.READY_FOR_SALE).toBe('в App Store');
    expect(STATE_LABEL.PENDING_DEVELOPER_RELEASE).toBe('одобрена, ждёт выпуска');
  });
});

describe('matchApps', () => {
  const docs = [{ repo: 'dkicekeeper/Tenra', kind: 'project', fields: { links: { store: 'https://apps.apple.com/app/id100' } } }];
  it('takes the passport’s store link first, then the name or the bundle id', () => {
    const got = matchApps(
      [
        { id: '100', name: 'Tenra: Finance', bundleId: 'com.x.money' },
        { id: '200', name: 'Платина', bundleId: 'kz.dkicekeeper.platina' },
        { id: '300', name: 'Gallery', bundleId: 'kz.dkicekeeper.design-kit.gallery' },
        { id: '400', name: 'Something Else', bundleId: 'com.other' },
      ],
      repos,
      docs,
      projects,
    );
    expect(got).toEqual([
      { id: '100', name: 'Tenra: Finance', bundleId: 'com.x.money', projectId: 'p-tenra' },
      { id: '200', name: 'Платина', bundleId: 'kz.dkicekeeper.platina', projectId: 'p-platina' },
      { id: '300', name: 'Gallery', bundleId: 'kz.dkicekeeper.design-kit.gallery', projectId: 'p-dk' },
      { id: '400', name: 'Something Else', bundleId: 'com.other', projectId: null },
    ]);
  });
});

describe('shortAppNames', () => {
  it('names a project’s only app after the project, and each of several by its name up to the first «:», «.», «–» or «—»', () => {
    const names = shortAppNames(
      [
        app({ name: 'Tenra: Budget, Expense Tracker' }),
        app({ id: '200', name: 'Paws World. Cat Match 3', projectId: 'p-platina' }),
        app({ id: '201', name: 'Paws Lite – Puzzle', projectId: 'p-platina' }),
        app({ id: '202', name: 'Paws — Pro', projectId: 'p-platina' }),
        app({ id: '203', name: 'Paws: Kids', projectId: 'p-platina' }),
        app({ id: '204', name: ': Odd', projectId: 'p-platina' }),
        app({ id: '900', name: 'Stray: Thing', projectId: null }),
      ],
      projects,
    );
    expect(Object.fromEntries(names)).toEqual({
      '100': 'Tenra',
      '200': 'Paws World',
      '201': 'Paws Lite',
      '202': 'Paws',
      '203': 'Paws',
      '204': ': Odd',
      '900': 'Stray',
    });
  });
});

describe('releaseSummaries', () => {
  it('names the live version, the one on its way and the newest build, with the PRs merged since', () => {
    const [s] = releaseSummaries(
      [app()],
      [version({ id: 'v2', version: '1.5', state: 'WAITING_FOR_REVIEW', createdAt: ago(3), buildNumber: '44', buildUploadedAt: ago(4) }), version()],
      [build({ id: 'b2', number: '44', version: '1.5', uploadedAt: ago(4) }), build(), build({ id: 'b3', number: '45', version: '1.5', uploadedAt: ago(1), expired: true })],
      [pr(1, 35), pr(2, 10), pr(3, 2), pr(4, 1, 'dkicekeeper/Platina')],
      repos,
      projects,
    );
    expect(s).toMatchObject({
      app: { id: '100', name: 'Tenra', label: 'Tenra' },
      projectId: 'p-tenra',
      live: { id: 'v1', version: '1.4', buildUploadedAt: ago(30) },
      pending: { id: 'v2', version: '1.5', state: 'WAITING_FOR_REVIEW', label: 'ждёт проверки' },
      build: { id: 'b2', number: '44', version: '1.5' },
      prsSinceLive: 2,
      prsSinceBuild: 1,
    });
  });

  it('has no live version before the first release and no PR count without a date', () => {
    const [s] = releaseSummaries([app({ id: '200', name: 'Platina', projectId: 'p-platina' })], [], [], [pr(4, 1, 'dkicekeeper/Platina')], repos, projects);
    expect(s).toMatchObject({ live: null, pending: null, build: null, prsSinceLive: null, prsSinceBuild: null });
  });

  it('forgets a version once a newer one is live', () => {
    const [s] = releaseSummaries([app()], [version({ id: 'v2', version: '1.5', createdAt: ago(3) }), version({ state: 'REPLACED_WITH_NEW_VERSION' })], [], [], repos, projects);
    expect(s?.live?.version).toBe('1.5');
    expect(s?.pending).toBeNull();
  });
});

describe('releaseAlerts', () => {
  const alerts = (versions: AppVersion[], builds: AppBuild[], prs: PullRequest[] = [], a = app({ name: 'Tenra: Budget, Expense Tracker' })) =>
    releaseAlerts(releaseSummaries([a], versions, builds, prs, repos, projects), NOW);

  it('asks the owner about a rejected version and an approved one waiting for release', () => {
    const rejected = alerts([version({ id: 'v2', version: '1.5', state: 'REJECTED', createdAt: ago(2) }), version()], [build()]);
    expect(
      alerts([version({ id: 'v2', version: '1.0', state: 'REJECTED', createdAt: ago(2) })], [], [], app({ name: 'Paws World. Cat Match 3', projectId: 'p-dk' }))[0]?.text,
    ).toBe('Apple отклонил DesignKit 1.0');
    expect(rejected).toEqual([
      expect.objectContaining({ key: 'release:v2:rejected', kind: 'release_rejected', level: 'request', projectId: 'p-tenra', text: 'Apple отклонил Tenra 1.5' }),
    ]);
    const waiting = alerts([version({ id: 'v2', version: '1.5', state: 'PENDING_DEVELOPER_RELEASE', createdAt: ago(2) }), version()], [build()]);
    expect(waiting).toEqual([expect.objectContaining({ key: 'release:v2:waiting', kind: 'release_waiting', level: 'request', text: 'Tenra 1.5 одобрена Apple и ждёт выпуска' })]);
  });

  it('notes a TestFlight build about to expire', () => {
    const got = alerts([version()], [build({ expiresAt: new Date(NOW.getTime() + 5 * DAY) })]);
    expect(got).toEqual([expect.objectContaining({ key: 'release:b1:expiring', kind: 'testflight_expiring', level: 'note', text: 'Tenra: сборка 1.4 (40) в TestFlight скоро истечёт' })]);
    expect(alerts([version()], [build({ expiresAt: new Date(NOW.getTime() + 8 * DAY) })])).toEqual([]);
  });

  it('notes changes that have waited a week for a TestFlight build, with no day count', () => {
    const got = alerts([version()], [build()], [pr(1, 9)]);
    expect(got).toEqual([expect.objectContaining({ key: 'release:b1:behind', kind: 'release_behind', level: 'note', text: 'Tenra: в main есть изменения, которых нет в TestFlight' })]);
    expect(alerts([version()], [build()], [pr(1, 6)])).toEqual([]);
  });

  it('notes a build that has lain in TestFlight for two weeks, newer than the App Store', () => {
    const unsent = build({ id: 'b2', number: '44', version: '1.5', uploadedAt: ago(15) });
    expect(alerts([version()], [unsent, build()])).toEqual([
      expect.objectContaining({ key: 'release:b2:unsent', kind: 'build_unsent', level: 'note', text: 'Tenra 1.5 (44) лежит в TestFlight и не отправлена в App Store' }),
    ]);
    // Sent for review, too fresh, or the app is not in the App Store yet: nothing to say.
    expect(alerts([version({ id: 'v2', version: '1.5', state: 'IN_REVIEW', createdAt: ago(1) }), version()], [unsent, build()])).toEqual([]);
    expect(alerts([version()], [{ ...unsent, uploadedAt: ago(13) }, build()])).toEqual([]);
    expect(alerts([], [unsent])).toEqual([]);
    // 1.10 is newer than 1.9.
    expect(alerts([version({ version: '1.10' })], [{ ...unsent, version: '1.9' }])).toEqual([]);
  });
});

describe('weekReleaseLines', () => {
  it('names what reached the App Store, went to Apple or came back, and the builds of the week', () => {
    const from = ago(7);
    const lines = weekReleaseLines(
      [app({ name: 'Tenra: Budget, Expense Tracker' })],
      [
        version({ id: 'v3', version: '1.6', state: 'WAITING_FOR_REVIEW', stateSince: ago(1) }),
        version({ id: 'v2', version: '1.5', state: 'READY_FOR_SALE', stateSince: ago(2) }),
        version({ stateSince: null }),
      ],
      [build({ id: 'b3', number: '46', version: '1.6', uploadedAt: ago(1) }), build({ id: 'b2', number: '45', version: '1.5', uploadedAt: ago(6) }), build()],
      from,
      NOW,
      projects,
    );
    expect(lines).toEqual({ 'p-tenra': ['вышла в App Store: Tenra 1.5', 'отправлена в Apple: Tenra 1.6', 'TestFlight: 2 сборки, последняя 1.6 (46)'] });
  });
});

describe('releaseBoard', () => {
  it('turns each project’s apps into plain rows with ages in days', () => {
    const summaries = releaseSummaries(
      [app({ name: 'Tenra: Budget' }), app({ id: '900', name: 'Stray', projectId: null })],
      [version({ id: 'v2', version: '1.5', state: 'REJECTED', createdAt: ago(3), stateSince: ago(1) }), version()],
      [build({ id: 'b2', number: '44', version: '1.5', uploadedAt: ago(4), expiresAt: new Date(NOW.getTime() + 2.5 * DAY) })],
      [pr(1, 2)],
      repos,
      projects,
    );
    expect(releaseBoard(summaries, NOW)).toEqual({
      'p-tenra': [
        {
          app: 'Tenra',
          live: { version: '1.4', days: 30 },
          pending: { version: '1.5', label: 'отклонена', tone: 'rejected', days: 1 },
          build: { name: '1.5 (44)', days: 4, expiresInDays: 3 },
          prsSinceLive: 1,
          prsSinceBuild: 1,
        },
      ],
    });
  });
});
