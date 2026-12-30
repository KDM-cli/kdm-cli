import { useEffect, useMemo, useState } from 'react';
import type { WebStatus, WebWorkloads } from '../server/web-data';
import { useCopilot, usePoll, useRoute, useScan } from './hooks';
import { linkTo, listWorkloads, PAGES, type Page, type Workload } from './model';
import { Analyze } from './pages/Analyze';
import { Copilot } from './pages/Copilot';
import { Logs } from './pages/Logs';
import { Overview } from './pages/Overview';
import { Restart } from './pages/Restart';
import { Settings } from './pages/Settings';
import { Workloads } from './pages/Workloads';
import { Icon, Notice, RestartContext } from './parts';

const TITLES: Record<Page, string> = { overview: 'Overview', workloads: 'Workloads', logs: 'Logs', analyze: 'Analyze', copilot: 'Copilot', settings: 'Settings' };

/** Shown when this tab has no valid token, for example after KDM was restarted. */
const SignedOut = () => (
  <main className="signed-out">
    <h1>Open KDM from your terminal</h1>
    <p className="quiet">Run <code>kdm web</code>, then open the link it prints. Each start creates a new private link, so older tabs stop working.</p>
  </main>
);

interface NavProps { version?: string; page: Page; working: Partial<Record<Page, boolean>> }

/** Dashboard navigation. On a narrow screen the links open from a menu button. */
function Nav({ page, working, version }: NavProps) {
  const [open, setOpen] = useState(false);
  return (
    <nav aria-label="Main" className={open ? 'open' : undefined}>
      <a className="brand" href={linkTo('overview')} onClick={() => setOpen(false)}><img src="/icon.svg" alt="" width="28" height="28" />KDM</a>
      <button type="button" className="menu" aria-label="Menu" aria-expanded={open} aria-controls="pages" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d={open ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} />
        </svg>
      </button>
      <div className="pages" id="pages">
        {PAGES.map(name => (
          <a key={name} href={linkTo(name)} aria-current={name === page ? 'page' : undefined} onClick={() => setOpen(false)}>
            <Icon name={name} />{TITLES[name]}{working[name] && <span className="spinner" aria-label="Working" />}
          </a>
        ))}
        {version && <span className="version">KDM v{version} · Local</span>}
      </div>
    </nav>
  );
}

/** Page frame, navigation and the data shared by all pages. */
export function App() {
  const { page, query } = useRoute();
  const status = usePoll<WebStatus>('/api/status', 15);
  const live = usePoll<WebWorkloads>('/api/workloads', 5);
  const { scan, ...controls } = useScan();
  const copilot = useCopilot();
  const workloads = useMemo(() => listWorkloads(live.data), [live.data]);
  const [restarting, setRestarting] = useState<Workload>();
  const [message, setMessage] = useState('');
  useEffect(() => setMessage(''), [page]);
  const working: Partial<Record<Page, boolean>> = { analyze: scan.status === 'running', copilot: Boolean(copilot.chat.working) };
  const error = live.error ?? status.error;
  if (error?.status === 401) return <SignedOut />;
  return (
    <div className="app">
      <Nav page={page} working={working} version={status.data?.version} />
      <main>
        {error && <Notice title="Not up to date" urgent>{error.message}</Notice>}
        <div role="status">{message && <Notice title={message} />}</div>
        <RestartContext value={setRestarting}>
        {page === 'overview' && <Overview status={status.data} data={live.data} workloads={workloads} />}
        {page === 'workloads' && <Workloads key={query.toString()} data={live.data} workloads={workloads} query={query} />}
        {page === 'logs' && <Logs workloads={workloads} query={query} />}
        {page === 'analyze' && <Analyze query={query} scan={scan} {...controls} />}
        {page === 'copilot' && <Copilot query={query} {...copilot} />}
        {page === 'settings' && <Settings query={query} />}
        </RestartContext>
        {restarting && <Restart workload={restarting} close={() => setRestarting(undefined)} done={text => {
          setRestarting(undefined);
          setMessage(text);
          live.refresh();
        }} />}
      </main>
    </div>
  );
}
