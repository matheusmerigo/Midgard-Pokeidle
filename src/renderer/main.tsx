import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import './icons';
import './index.css';

const App = lazy(() => import('./App').then((m) => ({ default: m.App })));
const StreamHubView = lazy(() =>
  import('./components/StreamHubView').then((m) => ({ default: m.StreamHubView })),
);

const params = new URLSearchParams(window.location.search);
const isStreamHub = params.get('view') === 'stream-hub';
const initialSlotId = params.get('slotId') ?? '';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      {isStreamHub ? <StreamHubView initialSlotId={initialSlotId} /> : <App />}
    </Suspense>
  </StrictMode>,
);
