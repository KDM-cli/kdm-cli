import { createRoot } from 'react-dom/client';
import { acceptLaunchLink } from './api';
import { App } from './App';

acceptLaunchLink();
// Opening a new link in an old tab only changes the part after #, which does not reload the page.
addEventListener('hashchange', () => { if (acceptLaunchLink()) location.reload(); });
createRoot(document.getElementById('root')!).render(<App />);
