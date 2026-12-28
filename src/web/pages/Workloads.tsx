import { useState } from 'react';
import type { WebWorkloads } from '../../server/web-data';
import { count, type Workload } from '../model';
import { Notice, Status, WorkloadActions } from '../parts';

const VIEWS: Record<string, { label: string; match: (item: Workload) => boolean }> = {
  all: { label: 'All workloads', match: () => true },
  failing: { label: 'Failing only', match: item => item.tone === 'failing' },
  pod: { label: 'Pods', match: item => item.kind === 'pod' },
  container: { label: 'Containers', match: item => item.kind === 'container' },
};

/** Tests whether a workload contains the search text in any visible column. */
function contains({ name, namespace, status, detail }: Workload, search: string): boolean {
  return [name, namespace, status, detail].some(value => value?.toLowerCase().includes(search));
}

const Row = ({ item }: { item: Workload }) => (
  <tr>
    <td data-label="Name" className="name">{item.name}</td>
    <td data-label="Type">{item.kind === 'pod' ? 'Pod' : 'Container'}</td>
    <td data-label="Namespace">{item.namespace ?? '–'}</td>
    <td data-label="Status"><Status tone={item.tone}>{item.status}</Status></td>
    <td data-label="Restarts" className="number">{item.restarts ?? '–'}</td>
    <td data-label="Node or image" className="detail">{item.detail}</td>
    <td><WorkloadActions workload={item} /></td>
  </tr>
);

interface Props { data?: WebWorkloads; workloads: Workload[]; query: URLSearchParams }

/** Every Pod and container, with search and filters. */
export function Workloads({ data, workloads, query }: Props) {
  const [search, setSearch] = useState('');
  const [view, setView] = useState(VIEWS[query.get('show') ?? ''] ? query.get('show')! : 'all');
  const [namespace, setNamespace] = useState('');
  if (!data) return <p className="quiet" role="status">Reading workloads…</p>;
  const namespaces = [...new Set(workloads.flatMap(item => item.namespace ?? []))].sort();
  const shown = workloads.filter(item => VIEWS[view].match(item) && (!namespace || item.namespace === namespace)
    && contains(item, search.trim().toLowerCase()));
  return (
    <>
      <h1>Workloads</h1>
      <div className="toolbar">
        <label>Search<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, status, node or image" /></label>
        <label>Show<select value={view} onChange={event => setView(event.target.value)}>
          {Object.entries(VIEWS).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Namespace<select value={namespace} onChange={event => setNamespace(event.target.value)}>
          <option value="">All</option>
          {namespaces.map(name => <option key={name}>{name}</option>)}
        </select></label>
      </div>
      {data.pods.error && <Notice title="Kubernetes is unavailable">{data.pods.error}</Notice>}
      {data.containers.error && <Notice title="Docker is unavailable">{data.containers.error}</Notice>}
      <p className="quiet" role="status">{shown.length === workloads.length ? count(shown.length, 'workload') : shown.length + ' of ' + count(workloads.length, 'workload')}</p>
      {shown.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Type</th><th>Namespace</th><th>Status</th><th className="number">Restarts</th><th>Node or image</th><th><span className="hidden">Actions</span></th></tr></thead>
            <tbody>{shown.map(item => <Row key={item.id} item={item} />)}</tbody>
          </table>
        </div>
      )}
    </>
  );
}
