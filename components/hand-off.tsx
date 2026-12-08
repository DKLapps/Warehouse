'use client';

import { useCallback, useState } from 'react';
import { openClaude } from './open-claude';
import { link } from './page';

export interface HandOffNotice {
  text: string;
  web: string | null;
}

/**
 * Hands a prompt to a new Claude session: copies it and opens Claude Desktop (the web on a phone).
 * Call `handOff` from the click itself: a browser fills the clipboard and opens an app only then.
 */
export function useHandOff() {
  const [notice, setNotice] = useState<HandOffNotice | null>(null);
  const handOff = useCallback((prompt: string) => {
    void navigator.clipboard?.writeText(prompt).catch(() => {});
    const where = openClaude(prompt, (web) =>
      setNotice({ text: 'Claude Desktop не открылся. Задание скопировано: вставьте его в новую сессию.', web }),
    );
    setNotice({
      text: where === 'web' ? 'Задание скопировано: вставьте его в новую сессию Claude.' : 'Задание скопировано и открыто в Claude Desktop.',
      web: null,
    });
  }, []);
  return { notice, handOff };
}

export function HandOffText({ notice, testid, className }: { notice: HandOffNotice; testid: string; className?: string }) {
  return (
    <p className={className ?? 'px-3 py-2 text-muted-foreground'} data-testid={testid}>
      {notice.text}
      {notice.web && (
        <>
          {' '}
          <a href={notice.web} target="_blank" rel="noreferrer" className={link}>
            Открыть Claude в браузере
          </a>
        </>
      )}
    </p>
  );
}
