import { Suspense } from 'react';
import { ProjectPage } from '@/components/project';

// The project comes from the address (useParams) and its data from the browser's copy of the board.
export default function Project() {
  return (
    <Suspense>
      <ProjectPage />
    </Suspense>
  );
}
