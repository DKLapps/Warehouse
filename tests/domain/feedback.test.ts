import { describe, expect, it } from 'vitest';
import { appsFromDocs, parseReviews, reviewAlerts, reviewPrompt, type Review } from '@/lib/domain/feedback';

const NOW = new Date('2026-12-08T12:00:00Z');

const review = (over: Partial<Review>): Review => ({
  id: 'r1', app: '6761530361', projectId: 'p-tenra', rating: 1, title: 'Вылетает', body: 'После обновления вылетает при входе.',
  nickname: 'anna', territory: 'KAZ', createdAt: new Date('2026-12-07T10:00:00Z'), status: 'new', ...over,
});

describe('parseReviews', () => {
  it('reads Apple’s customer reviews and keeps what it cannot use out', () => {
    const json = {
      data: [
        { type: 'customerReviews', id: 'a', attributes: { rating: 5, title: 'Отлично', body: 'Всё нравится', reviewerNickname: 'bob', createdDate: '2026-12-07T10:00:00-08:00', territory: 'USA' } },
        { type: 'customerReviews', id: 'b', attributes: { rating: 2, body: 'x'.repeat(5000), createdDate: '2026-12-06T10:00:00Z' } },
        { type: 'customerReviews', id: 'c', attributes: { rating: 9, createdDate: '2026-12-06T10:00:00Z' } },
        { type: 'other', id: 'd', attributes: {} },
      ],
    };
    const out = parseReviews(json, '123', 'p-a');
    expect(out.map((r) => r.id)).toEqual(['a', 'b']);
    expect(out[0]).toEqual({
      id: 'a', app: '123', projectId: 'p-a', rating: 5, title: 'Отлично', body: 'Всё нравится', nickname: 'bob', territory: 'USA',
      createdAt: new Date('2026-12-07T18:00:00Z'), status: 'new',
    });
    expect(out[1]!.title).toBeNull();
    expect(out[1]!.body.length).toBe(4000);
    expect(parseReviews({ nothing: true }, '123', null)).toEqual([]);
  });
});

describe('appsFromDocs', () => {
  it('takes each project’s App Store id from its passport, once', () => {
    const repos = [
      { fullName: 'o/tenra', projectId: 'p-tenra' },
      { fullName: 'o/tenra-assets', projectId: 'p-tenra' },
      { fullName: 'o/site', projectId: 'p-site' },
    ];
    const docs = [
      { repo: 'o/tenra', kind: 'project', fields: { links: { store: 'https://apps.apple.com/kz/app/tenra/id6761530361' } } },
      { repo: 'o/tenra-assets', kind: 'project', fields: { links: { store: 'https://apps.apple.com/app/id6761530361' } } },
      { repo: 'o/site', kind: 'project', fields: { links: { site: 'https://x' } } },
      { repo: 'o/tenra', kind: 'task', fields: { links: { store: 'https://apps.apple.com/app/id1' } } },
    ];
    expect(appsFromDocs(repos, docs)).toEqual([{ app: '6761530361', projectId: 'p-tenra' }]);
  });
});

describe('reviewAlerts', () => {
  it('a new review of one or two stars is a note until it is read', () => {
    const out = reviewAlerts([review({}), review({ id: 'r2', rating: 3 }), review({ id: 'r3', rating: 2, status: 'read' })]);
    expect(out).toEqual([
      expect.objectContaining({ key: 'review:r1', kind: 'review_low', level: 'note', projectId: 'p-tenra', since: new Date('2026-12-07T10:00:00Z') }),
    ]);
    expect(out[0]!.text).toBe('отзыв 1★: Вылетает');
    expect(reviewAlerts([review({ title: null })])[0]!.text).toBe('отзыв 1★: После обновления вылетает при входе.');
  });
});

describe('reviewPrompt', () => {
  it('asks a session to write a task in the project’s backlog, quoting the review', () => {
    const text = reviewPrompt(review({}), 'Tenra', ['o/tenra']);
    expect(text).toContain('Tenra');
    expect(text).toContain('o/tenra');
    expect(text).toContain('docs/backlog/');
    expect(text).toContain('> После обновления вылетает при входе.');
    expect(text).toContain('1★');
    expect(text).toContain('шаги списком в конце сообщения');
    expect(text).not.toContain('Статус:');
    void NOW;
  });
});
