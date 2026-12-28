import { useEffect, useState, type FormEvent } from 'react';
import type { WebSettings } from '../../server/web-settings';
import { getJson } from '../api';
import { useAction } from '../hooks';
import { linkTo } from '../model';
import { Dialog, Notice } from '../parts';
import { Cache } from './Cache';
import { Checks } from './Checks';
import { Notifications } from './Notifications';
import { Providers } from './Providers';

/** What every settings form needs. `save` returns whether KDM accepted the change. */
export interface SettingsProps {
  settings: WebSettings;
  busy: boolean;
  /** Why the last change was refused. */
  error?: string;
  save: (path: string, body: object, done: string) => Promise<boolean>;
}

const SECTIONS = { providers: 'AI providers', checks: 'Checks', notifications: 'Alerts', cache: 'Saved explanations', reset: 'Reset' };
type Section = keyof typeof SECTIONS;

/** Forgets every setting after a confirmation. */
function Reset({ busy, save }: SettingsProps) {
  const [asking, setAsking] = useState(false);
  return (
    <section>
      <h2>Reset KDM</h2>
      <p>Removes all settings from this computer: AI providers and their keys, checks, custom checks and alerts. Your clusters and containers are not changed.</p>
      <button type="button" className="danger" onClick={() => setAsking(true)}>Reset all settings</button>
      {asking && (
        <Dialog title="Reset all settings?" close={() => setAsking(false)}>
          <p>This also applies to KDM in your terminal, and it cannot be undone.</p>
          <div className="toolbar">
            <button type="button" className="danger" disabled={busy} onClick={() => void save('clear', {}, 'All settings were removed.').then(() => setAsking(false))}>Reset all settings</button>
            <button type="button" onClick={() => setAsking(false)} autoFocus>Cancel</button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

/** Settings shared with the terminal. */
export function Settings({ query }: { query: URLSearchParams }) {
  const [settings, setSettings] = useState<WebSettings>();
  const [failure, setFailure] = useState('');
  const [done, setDone] = useState('');
  const { busy, error, send } = useAction();
  const asked = query.get('section') ?? '';
  const section = Object.hasOwn(SECTIONS, asked) ? asked as Section : 'providers';
  useEffect(() => {
    const abort = new AbortController();
    setDone('');
    getJson<WebSettings>('/api/settings', abort.signal).then(setSettings, (reason: Error) => { if (!abort.signal.aborted) setFailure(reason.message); });
    return () => abort.abort();
  }, [section]);
  const save: SettingsProps['save'] = async (path, body, message) => {
    setDone('');
    const next = await send<WebSettings>('/api/settings/' + path, body);
    if (!next) return false;
    setSettings(next);
    setDone(message);
    return true;
  };
  const props = settings && { settings, busy, error, save };
  return (
    <>
      <h1>Settings</h1>
      <div className="tabs" role="navigation" aria-label="Settings">
        {Object.entries(SECTIONS).map(([key, title]) => <a key={key} href={linkTo('settings', { section: key })} aria-current={key === section ? 'page' : undefined}>{title}</a>)}
      </div>
      {failure && <Notice title="Could not read the settings" urgent>{failure}</Notice>}
      {error && <Notice title="Not saved" urgent>{error}</Notice>}
      <div role="status">{done && <Notice title={done} />}</div>
      {props && section === 'providers' && <Providers {...props} />}
      {props && section === 'checks' && <Checks key={settings.activeChecks.join()} {...props} />}
      {props && section === 'notifications' && <Notifications key={settings.notifications.service} {...props} />}
      {section === 'cache' && <Cache />}
      {props && section === 'reset' && <Reset {...props} />}
    </>
  );
}

/** Runs a form handler without reloading the page. */
export const onSubmit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};
