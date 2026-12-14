'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { useBoardData } from './board-data';
import { Button } from './ui/button';
import { NativeSelect, NativeSelectOption } from './ui/native-select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';

type Outcome = { ok: true; url: string; title: string; project: string | null } | { ok: false; reason: string };

const WHY: Record<string, string> = {
  empty: 'Напишите хотя бы название.',
  nowhere: 'У проекта нет репозитория с docs/project.md: не знаю, куда записать.',
  denied: 'Приложению GitHub нужно право Contents: Read and write (Settings → Developer settings → GitHub Apps).',
};

/**
 * «Записать»: a note becomes an idea in the project's backlog (docs/backlog/, a commit by the app).
 * `projectId` picks the project at the start, as on a project's own page.
 */
export function CaptureButton({ projectId = null, className }: { projectId?: string | null; className?: string }) {
  const { board } = useBoardData();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [project, setProject] = useState<string>(projectId ?? '');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const projects = [...(board?.projects ?? [])].sort((a, b) => a.name.localeCompare(b.name));

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setOutcome(null);
    const res = await fetch('/api/capture', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, projectId: project || null }),
    }).catch(() => null);
    if (res?.status === 401) {
      router.replace('/login');
      return;
    }
    const out = ((await res?.json().catch(() => null)) as Outcome | null) ?? { ok: false, reason: 'failed' };
    setOutcome(out);
    setBusy(false);
    if (out.ok) setText('');
  };

  return (
    <>
      <Button size="sm" className={className} onClick={() => (setOpen(true), setOutcome(null))} data-testid="capture-open">
        Записать
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-md" data-testid="capture">
          <SheetHeader className="pr-12">
            <SheetTitle>Записать задачу или идею</SheetTitle>
            <SheetDescription>Первая строка — название, дальше — подробности. Запись попадёт в бэклог проекта как идея.</SheetDescription>
          </SheetHeader>
          <form onSubmit={send} className="flex flex-col gap-3 px-4 pb-4">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Проект</span>
              <NativeSelect value={project} onChange={(e) => setProject(e.target.value)} data-testid="capture-project">
                <NativeSelectOption value="">Без проекта (в Warehouse)</NativeSelectOption>
                {projects.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Текст</span>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(e);
                }}
                rows={6}
                maxLength={10_000}
                placeholder={'Экспорт в CSV\nЧтобы считать расходы в таблице'}
                className="min-h-32 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
                data-testid="capture-text"
                autoFocus
              />
            </label>
            <Button type="submit" disabled={busy || !text.trim()} className="self-start" data-testid="capture-send">
              {busy ? 'Записываю…' : 'Записать'}
            </Button>
            {outcome && (
              <p role="status" className={cn('text-sm', outcome.ok ? 'text-success' : 'text-destructive')} data-testid="capture-outcome">
                {outcome.ok ? (
                  <>
                    Записано{outcome.project ? ` в ${outcome.project}` : ''}:{' '}
                    <a href={outcome.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                      «{outcome.title}»
                    </a>
                    . В «Задачах и планах» появится после ближайшей сверки.
                  </>
                ) : (
                  (WHY[outcome.reason] ?? 'GitHub не принял запись, попробуйте ещё раз.')
                )}
              </p>
            )}
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
