import { useState } from 'react';
import type { WebCache } from '../../server/web-settings';
import { useAction, usePoll } from '../hooks';
import { count } from '../model';
import { Dialog, Notice, Prose } from '../parts';

/** Shows one saved explanation. */
function Entry({ id, close }: { id: string; close: () => void }) {
  const { data, error } = usePoll<{ text: string }>('/api/cache/entry?key=' + encodeURIComponent(id), 86400);
  return (
    <Dialog title="Saved explanation" close={close}>
      {error && <Notice title="Could not read it" urgent>{error.message}</Notice>}
      {data && <Prose text={data.text} />}
      <div className="toolbar"><button type="button" onClick={close}>Close</button></div>
    </Dialog>
  );
}

/** Saved AI explanations, which KDM reuses instead of asking the provider again. */
export function Cache() {
  const { data, error, refresh } = usePoll<WebCache>('/api/cache', 30);
  const { busy, error: failure, send } = useAction();
  const [open, setOpen] = useState('');
  const [purging, setPurging] = useState(false);
  const change = (path: string, body: object) => send('/api/cache/' + path, body).then(refresh);
  if (!data) return error ? <Notice title="Could not read the saved explanations" urgent>{error.message}</Notice> : <p className="quiet" role="status">Reading…</p>;
  const { entries } = data;
  return (
    <section>
      <p>KDM keeps AI explanations on this computer and reuses them, which saves time and tokens. {entries.length ? count(entries.length, 'explanation') + ' saved.' : 'Nothing is saved yet.'}</p>
      {failure && <Notice title="That did not work" urgent>{failure}</Notice>}
      <ul className="rows">{entries.map(({ key, createdAt, sizeBytes = 0 }) => (
        <li key={key}>
          <span className="name"><code>{key.slice(0, 16)}</code><small>{createdAt && new Date(createdAt).toLocaleString()} · {(sizeBytes / 1000).toFixed(1)} KB</small></span>
          <span className="actions">
            <button type="button" className="link" onClick={() => setOpen(key)} aria-label={'View ' + key.slice(0, 16)}>View</button>
            <button type="button" className="link" disabled={busy} onClick={() => void change('remove', { key })} aria-label={'Remove ' + key.slice(0, 16)}>Remove</button>
          </span>
        </li>
      ))}</ul>
      {entries.length > 0 && <button type="button" onClick={() => setPurging(true)}>Remove all</button>}
      {open && <Entry id={open} close={() => setOpen('')} />}
      {purging && (
        <Dialog title="Remove all saved explanations?" close={() => setPurging(false)}>
          <p>KDM asks the AI provider again the next time you explain these findings.</p>
          <div className="toolbar">
            <button type="button" className="danger" disabled={busy} onClick={() => void change('purge', {}).then(() => setPurging(false))}>Remove all</button>
            <button type="button" onClick={() => setPurging(false)} autoFocus>Cancel</button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
