import type { BoardResponse } from '@/lib/domain/overview';

/** A busy afternoon: what needs the owner across the projects. */
export const BOARD: BoardResponse = {
  generatedAt: new Date().toISOString(),
  snoozed: 1,
  warnings: [],
  attention: [
    { id: 'i1', level: 'request', kind: 'release_rejected', project: 'Platina', text: 'Apple отклонила версию 1.0: ответить в App Store Connect', ageMin: 540, fresh: true, prUrl: null },
    { id: 'i2', level: 'request', kind: 'release_waiting', project: 'Tenra', text: 'Версия 2.4 одобрена Apple и ждёт выпуска', ageMin: 30, fresh: false, prUrl: null },
    { id: 'i3', level: 'note', kind: 'review_low', project: 'Tenra', text: 'Отзыв на 1 звезду: «не синхронизируется»', ageMin: 3 * 1440, fresh: false, prUrl: null },
    { id: 'i4', level: 'note', kind: 'standard_issues', project: 'Dalada', text: 'проект отступил от стандарта: 2 замечания', ageMin: 7 * 1440, fresh: false, prUrl: null },
  ],
  projects: [
    { id: 'p-platina', name: 'Platina', waiting: 1 },
    { id: 'p-tenra', name: 'Tenra', waiting: 2 },
    { id: 'p-dalada', name: 'Dalada', waiting: 1 },
  ],
};

/** Platina is not in the App Store yet: its 1.0 came back from Apple, testers have a build. */
BOARD.releases = {
  'p-platina': [
    {
      app: 'Platina',
      live: null,
      pending: { version: '1.0', label: 'отклонена', tone: 'rejected', days: 2 },
      build: { name: '1.0 (57)', days: 3, expiresInDays: 5 },
      prsSinceLive: null,
      prsSinceBuild: 4,
    },
  ],
};

export const EMPTY_BOARD: BoardResponse = {
  generatedAt: new Date().toISOString(),
  snoozed: 0,
  warnings: ['GitHub не сверялся больше трёх часов — данные о PR могут быть устаревшими'],
  attention: [],
  projects: [],
};
