import { useLayoutEffect, useRef, useState } from 'react';
import type { WebLogs } from '../../server/web-data';
import { usePoll } from '../hooks';
import { logsLink, matchingLines, type Workload } from '../model';
import { Notice } from '../parts';

const TAILS = [100, 200, 1000, 5000];

/** Finds the workload named in the address bar. */
function selected(workloads: Workload[], query: URLSearchParams): Workload | undefined {
  return workloads.find(({ kind, name, namespace }) =>
    kind === query.get('kind') && name === query.get('name') && (namespace ?? null) === query.get('namespace'));
}

/** Log text of one workload. Follows new lines unless the reader scrolled up. */
function LogView({ query }: { query: URLSearchParams }) {
  const [tail, setTail] = useState(200);
  const [follow, setFollow] = useState(true);
  const [search, setSearch] = useState('');
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const request = new URLSearchParams(query);
  request.set('tail', String(tail));
  const { data, error, refresh } = usePoll<WebLogs>('/api/logs?' + request, follow ? 3 : 86400);
  const lines = data ? matchingLines(data.text, search) : [];
  const empty = data && !data.text.trim();
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [data, search]);
  return (
    <>
      <div className="toolbar">
        <label>Find in logs<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <label>Lines<select value={tail} onChange={event => setTail(Number(event.target.value))}>
          {TAILS.map(value => <option key={value} value={value}>Last {value}</option>)}
        </select></label>
        <label className="check"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} />Follow new lines</label>
        {!follow && <button type="button" onClick={refresh}>Refresh</button>}
      </div>
      {error && <Notice title="Could not read these logs" urgent>{error.message}</Notice>}
      {!data && !error && <p className="quiet" role="status">Reading logs…</p>}
      {empty && <p className="quiet">This workload has not written any logs.</p>}
      {data && !empty && !lines.length && <p className="quiet">No lines contain “{search.trim()}”.</p>}
      {!empty && lines.length > 0 && (
        <pre className="logs" ref={box} tabIndex={0} aria-label="Log lines" onScroll={({ currentTarget: view }) => {
          atEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
        }}>{lines.join('\n')}</pre>
      )}
    </>
  );
}

/** Logs of a chosen Pod or container. */
export function Logs({ workloads, query }: { workloads: Workload[]; query: URLSearchParams }) {
  const current = selected(workloads, query);
  const name = query.get('name');
  return (
    <>
      <h1>Logs</h1>
      <div className="toolbar">
        <label className="wide">Workload<select value={current?.id ?? ''} onChange={event => {
          const next = workloads.find(item => item.id === event.target.value);
          if (next) location.hash = logsLink(next);
        }}>
          <option value="" disabled>{name && !current ? name + ' (no longer listed)' : 'Choose a Pod or container'}</option>
          {workloads.map(item => <option key={item.id} value={item.id}>{(item.namespace ?? 'Docker') + ' / ' + item.name + ' – ' + item.status}</option>)}
        </select></label>
      </div>
      {name && <LogView key={query.toString()} query={query} />}
    </>
  );
}
