import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './icons';
import './index.css';

const App = lazy(() => import('./App').then((m) => ({ default: m.App })));
const ConnectionsPage = lazy(() =>
  import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage })),
);

const params = new URLSearchParams(window.location.search);
const isStreamHub = params.get('view') === 'stream-hub';
const initialSlotId = params.get('slotId') ?? '';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      {isStreamHub ? <ConnectionsPage initialSlotId={initialSlotId} /> : <App />}
    </Suspense>
  </StrictMode>,
);
