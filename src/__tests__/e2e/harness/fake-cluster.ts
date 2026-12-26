import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execCLI } from './cli-runner';

type Resource = { metadata: { name: string; namespace?: string; [key: string]: unknown }; [key: string]: unknown };
type Reply = { status: number; message?: string } | { body: string } | 'hang';

/** Every resource type the core analyzers read, by API group version. */
const served: Record<string, Record<string, string>> = {
  v1: { pods: 'Pod', services: 'Service', endpoints: 'Endpoints', nodes: 'Node', events: 'Event', configmaps: 'ConfigMap',
    secrets: 'Secret', namespaces: 'Namespace', persistentvolumeclaims: 'PersistentVolumeClaim', serviceaccounts: 'ServiceAccount' },
  'apps/v1': { deployments: 'Deployment', replicasets: 'ReplicaSet', statefulsets: 'StatefulSet', daemonsets: 'DaemonSet' },
  'batch/v1': { jobs: 'Job', cronjobs: 'CronJob' },
};
const clusterScoped = new Set(['nodes', 'namespaces']);

export interface FakeCluster {
  /** Resources by plural name, for example `pods`. */
  resources: Record<string, Resource[]>;
  /** Pod logs by pod name. */
  logs: Record<string, string>;
  /** Replies that replace the normal list or get response, by plural name. */
  replies: Record<string, Reply>;
  /** Split lists into pages of this size. */
  pageSize?: number;
  requests: string[];
  run: (args: string[], env?: NodeJS.ProcessEnv) => ReturnType<typeof execCLI>;
  close: () => Promise<void>;
}

function send(response: ServerResponse, status: number, body: unknown, type = 'application/json') {
  response.writeHead(status, { 'content-type': type });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const failure = (code: number, message: string) => ({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code, message });

/** Serves Kubernetes over real HTTP, so the compiled CLI runs with nothing inside it mocked. */
export async function startFakeCluster(): Promise<FakeCluster> {
  const home = await mkdtemp(path.join(tmpdir(), 'kdm-cluster-'));
  const kubeconfig = path.join(home, 'kubeconfig');
  const cluster = { resources: {}, logs: {}, replies: {}, requests: [] } as unknown as FakeCluster;

  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    cluster.requests.push(`${request.method} ${url.pathname}`);
    const match = /^\/(?:api|apis\/([^/]+))\/(v[^/]+)(?:\/(.*))?$/.exec(url.pathname);
    const version = match && [match[1], match[2]].filter(Boolean).join('/');
    const kinds = version && served[version];
    if (!match || !kinds) return send(response, 404, failure(404, 'not found'));

    if (!match[3]) {
      return send(response, 200, { kind: 'APIResourceList', groupVersion: version, resources: Object.entries(kinds)
        .map(([name, kind]) => ({ name, kind, singularName: '', namespaced: !clusterScoped.has(name), verbs: ['get', 'list', 'watch'] }))
        .concat(version === 'v1' ? [{ name: 'pods/log', kind: 'Pod', singularName: '', namespaced: true, verbs: ['get'] }] : []) });
    }
    const parts = match[3].split('/');
    const namespace = parts[0] === 'namespaces' && parts.length > 2 ? parts[1] : undefined;
    const [plural, name, subresource] = namespace ? parts.slice(2) : parts;
    const kind = kinds[plural];
    if (!kind) return send(response, 404, failure(404, 'not found'));

    const reply = cluster.replies[subresource ? `${plural}/${subresource}` : plural];
    if (reply === 'hang') return;
    if (reply && 'body' in reply) return send(response, 200, reply.body);
    if (reply) return send(response, reply.status, failure(reply.status, reply.message ?? 'injected failure'));
    if (subresource === 'log') return send(response, 200, cluster.logs[name] ?? '', 'text/plain');

    const stored = (cluster.resources[plural] ?? [])
      .filter(item => !namespace || item.metadata.namespace === namespace)
      .map(item => ({ apiVersion: version, kind, ...item }));
    if (name) {
      const found = stored.find(item => item.metadata.name === name);
      return found ? send(response, 200, found) : send(response, 404, failure(404, `${plural} "${name}" not found`));
    }
    const wanted = (url.searchParams.get('fieldSelector') ?? '').split(',').filter(Boolean).map(term => term.split('='));
    const items = stored.filter(item => wanted.every(([field, value]) =>
      String(field.split('.').reduce<any>((node, key) => node?.[key], item) ?? '') === value));
    const start = Number(url.searchParams.get('continue') ?? 0);
    const end = start + (cluster.pageSize ?? items.length);
    send(response, 200, { apiVersion: version, kind: `${kind}List`,
      metadata: end < items.length ? { continue: String(end) } : {}, items: items.slice(start, end) });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const name = 'fake';
  // JSON is valid YAML, so this stays independent of indentation.
  await writeFile(kubeconfig, JSON.stringify({
    apiVersion: 'v1', kind: 'Config', 'current-context': name,
    clusters: [{ name, cluster: { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      // The client refuses plain HTTP without this. The server only listens on loopback.
      'insecure-skip-tls-verify': true } }],
    contexts: [{ name, context: { cluster: name, user: name } }], users: [{ name, user: {} }],
  }));

  cluster.run = (args, env) => execCLI(args, { timeout: 30_000, env: {
    // An empty home keeps saved providers, filters and caches out of the result.
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, APPDATA: home, LOCALAPPDATA: home,
    KUBECONFIG: kubeconfig, NO_COLOR: '1', ...env,
  } });
  cluster.close = async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  };
  return cluster;
}

export const NAMESPACE = 'demo';
const uid = (name: string) => `uid-${name}`;
export const ownedBy = (kind: string, name: string) => [{ apiVersion: kind === 'Job' ? 'batch/v1' : 'apps/v1', kind, name, uid: uid(name), controller: true }];
export const object = (name: string, fields: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}): Resource =>
  ({ metadata: { name, namespace: NAMESPACE, uid: uid(name), creationTimestamp: '2026-01-01T00:00:00Z', ...metadata }, ...fields });

/** A pod with one container called `app`. */
export function pod(name: string, container: Record<string, unknown> = {}, { phase = 'Running', ...metadata }: Record<string, unknown> = {}) {
  const ready = !Object.keys(container).length;
  return object(name, {
    spec: { nodeName: 'node-1', containers: [{ name: 'app', image: 'example.com/app:1' }] },
    status: { phase, containerStatuses: [{ name: 'app', image: 'example.com/app:1', imageID: '', ready, restartCount: 0,
      state: { running: { startedAt: '2026-01-01T00:00:00Z' } }, ...container }] },
  }, metadata);
}

export const node = (name: string, ready = 'True') => object(name, {
  spec: {}, status: { conditions: [{ type: 'Ready', status: ready, reason: 'KubeletReady', message: 'posting status' }] },
}, { namespace: undefined });
