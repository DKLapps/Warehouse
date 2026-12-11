import { describe, expect, it } from 'vitest';
import { claudeLinks } from '@/lib/domain/claude-link';

describe('claudeLinks', () => {
  it('opens a new session of Claude Desktop with the prompt in its box, and the web as the way back', () => {
    const l = claudeLinks('Сделай задачу\nдва');
    expect(l.desktop).toBe(`claude://code/new?q=${encodeURIComponent('Сделай задачу\nдва')}`);
    expect(l.web).toBe('https://claude.ai/code');
  });

  it('a prompt over the link limit goes by the clipboard alone', () => {
    expect(claudeLinks('я'.repeat(5001)).desktop).toBe('claude://code/new');
  });
});
