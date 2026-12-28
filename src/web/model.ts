import { statusTone } from '../kubernetes/pod-status';
import type { WebWorkloads } from '../server/web-data';

export type Tone = 'healthy' | 'pending' | 'failing' | 'stopped';

/** A Pod or container, in the shape the tables use. */
export interface Workload {
  id: string;
  kind: 'pod' | 'container';
  name: string;
  /** Namespace of a Pod. */
  namespace?: string;
  status: string;
  tone: Tone;
  /** Where it runs or what it runs, for the last column. */
  detail: string;
  restarts?: number;
}

type Container = WebWorkloads['containers']['items'][number];

/** Groups a container by state, exit code and Docker health check. */
export function containerTone({ state, status }: Pick<Container, 'state' | 'status'>): Tone {
  if (state === 'created' || (state === 'exited' && /^Exited \(0\)/.test(status))) return 'stopped';
  if (state === 'paused' || /\(health: starting\)/.test(status)) return 'pending';
  return /\(unhealthy\)/.test(status) ? 'failing' : statusTone(state);
}

const URGENCY: Record<Tone, number> = { failing: 0, pending: 1, healthy: 2, stopped: 3 };

/** Joins Pods and containers into one list, with the ones that need attention first. */
export function listWorkloads(data?: WebWorkloads): Workload[] {
  if (!data) return [];
  const pods = data.pods.items.map((pod): Workload => ({
    id: 'pod/' + pod.namespace + '/' + pod.name, kind: 'pod', name: pod.name, namespace: pod.namespace,
    status: pod.status, tone: statusTone(pod.status), detail: pod.node, restarts: pod.restarts,
  }));
  const containers = data.containers.items.map((container): Workload => ({
    id: 'container/' + container.name, kind: 'container', name: container.name,
    status: container.status || container.state, tone: containerTone(container), detail: container.image,
  }));
  return [...pods, ...containers].sort((a, b) => URGENCY[a.tone] - URGENCY[b.tone] || a.id.localeCompare(b.id));
}

export const PAGES = ['overview', 'workloads', 'logs', 'analyze', 'copilot', 'settings'] as const;
export type Page = typeof PAGES[number];
export interface Route { page: Page; query: URLSearchParams }

/** Reads a page and its options from the address bar, for example #/logs?kind=pod&name=api. */
export function parseRoute(hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  return { page: PAGES.find(page => page === path) ?? 'overview', query: new URLSearchParams(query) };
}

/** Builds the link for a page. Empty options are left out. */
export function linkTo(page: Page, options: Record<string, string | undefined> = {}): string {
  const query = new URLSearchParams(Object.entries(options).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return '#/' + page + (query.size ? '?' + query : '');
}

export const logsLink = ({ kind, name, namespace }: Workload) => linkTo('logs', { kind, name, namespace });
export const analyzeLink = ({ name, namespace }: Workload) => linkTo('analyze', { target: 'Pod/' + name, namespace });

export const copilotLink = ({ kind, name, namespace }: Workload) => linkTo('copilot', { kind, name, namespace });

/** Counts something, with the right plural. */
export const count = (total: number, noun: string) => total + ' ' + noun + (total === 1 ? '' : 's');

/** Removes terminal colour codes, which programs often write to their logs. */
// eslint-disable-next-line no-control-regex
export const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Reads request headers written as one Name=value per line. A line without a name or value is reported. */
export function parseHeaders(text: string): Record<string, string> {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  return Object.fromEntries(lines.map(line => {
    const at = line.indexOf('=');
    if (at < 1) throw new Error('Write each header as Name=value.');
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}

/** Keeps the log lines that contain the search text. */
export function matchingLines(text: string, search: string): string[] {
  const lines = plain(text).replace(/\n$/, '').split('\n');
  const wanted = search.trim().toLowerCase();
  return wanted ? lines.filter(line => line.toLowerCase().includes(wanted)) : lines;
}
