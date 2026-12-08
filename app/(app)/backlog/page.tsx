import { Suspense } from 'react';
import { Backlog } from '@/components/backlog';

// The chosen project comes from the address (useSearchParams): read in the browser.
export default function BacklogPage() {
  return (
    <Suspense>
      <Backlog />
    </Suspense>
  );
}
