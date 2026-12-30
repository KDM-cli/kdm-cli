import { request } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAnalysis } from '../analysis/analysis';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import { getRunningContainers } from '../docker/containers';
import { checkK8sConnection, forgetKubeConfig } from '../kubernetes/client';
import { getRunningPods } from '../kubernetes/pods';
import { createWebServer, type WebServer } from '../server/web-server';
import { readContainerLogs, readPodLogs } from '../ui/workload-logs';

vi.mock('../analysis/analysis', () => ({ runAnalysis: vi.fn(), resolveBackend: () => 'openai', reportIdentities: () => [] }));
const completion = vi.hoisted(() => vi.fn(async (_prompt: string) => 'A deployment manages replicas.'));
vi.mock('../ai/factory', () => ({ createAIClient: async () => ({ getCompletion: completion }) }));
vi.mock('../tools/docker-tools', () => ({
  dockerInspectContainerTool: { execute: async () => ({ state: 'exited', exitCode: 137, oomKilled: true, env: ['PRIVATE_VALUE'] }) },
}));
vi.mock('../kubernetes/client', () => ({
  checkK8sConnection: vi.fn(async () => ({ connected: true, podCount: 2 })),
  forgetKubeConfig: vi.fn(),
  getKubeConfig: () => ({ getCurrentContext: () => 'demo' }), getK8sApi: vi.fn(), getAppsApi: vi.fn(),
}));
vi.mock('../kubernetes/pods', () => ({ getRunningPods: vi.fn(async () => []), getK8sClusterStats: vi.fn() }));
vi.mock('../docker/client', () => ({ checkDockerConnection: async () => ({ connected: true, containerCount: 1 }), getDockerClient: vi.fn() }));
vi.mock('../docker/containers', () => ({ getRunningContainers: vi.fn(async () => []), getDockerSystemStats: vi.fn() }));
vi.mock('../minikube/client', () => ({ checkMinikubeConnection: async () => ({ installed: false, running: false, unknown: false }) }));
vi.mock('../ui/workload-logs', () => ({ readPodLogs: vi.fn(async () => 'pod log'), readContainerLogs: vi.fn(async () => 'container log') }));
vi.mock('../config/store', () => ({
  getConfig: () => ({ ai: { defaultProvider: 'openai', providers: [{ name: 'noop', model: 'test' }, { name: 'openai', model: 'gpt', password: 'secret-key', customHeaders: { a: 'secret-header' } }] } }),
  getActiveFilters: () => [], getAIConfig: () => ({ providers: [] }), getCacheConfig: () => ({ type: 'file', enabled: false }),
}));

const report: AnalysisOutput = { status: 'OK', problems: 0, results: [], errors: [] };
let assets: string;
let server: WebServer;
let token: string;

beforeAll(() => {
  assets = mkdtempSync(join(tmpdir(), 'kdm-web-'));
  for (const file of ['index.html', 'app.js', 'style.css', 'icon.svg', 'plus-jakarta-sans-latin-wght-normal.woff2']) writeFileSync(join(assets, file), file);
});
afterAll(() => rmSync(assets, { recursive: true }));
beforeEach(async () => {
  server = await createWebServer({ port: 0, assets });
  token = server.url.split('#token=')[1];
});
afterEach(() => {
  server.close();
  vi.clearAllMocks();
});

const call = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: { Authorization: 'Bearer ' + token, ...init.headers } });
const analyze = (body: string, init: RequestInit = {}) =>
  call('/api/analyze', { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, ...init });

/** Sends headers that fetch does not allow, such as Host. */
const rawStatus = (path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
  request({ port: server.port, host: '127.0.0.1', path, headers }, res => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end();
});

describe('access', () => {
  it.each([
    { name: 'no token', headers: { Authorization: '' } },
    { name: 'a wrong token', headers: { Authorization: 'Bearer wrong' } },
  ])('refuses the API with $name', async ({ headers }) => {
    expect((await call('/api/workloads', { headers })).status).toBe(401);
    expect(getRunningPods).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a foreign host name', headers: { Host: 'evil.example:4848' } },
    { name: 'a host that only starts like a local one', headers: { Host: '127.0.0.1.evil.example' } },
    { name: 'a foreign origin', headers: { Origin: 'http://evil.example' } },
    { name: 'another port on this machine as origin', headers: { Origin: 'http://127.0.0.1:1' } },
  ])('refuses $name even with a valid token', async ({ headers }) => {
    expect(await rawStatus('/api/workloads', { Authorization: 'Bearer ' + token, ...headers })).toBe(403);
    expect(getRunningPods).not.toHaveBeenCalled();
  });

  it('creates a different token on each start', async () => {
    const other = await createWebServer({ port: 0, assets });
    other.close();
    expect(other.url.split('#token=')[1]).not.toBe(token);
  });

  it('serves the page without a token and blocks inline scripts', async () => {
    const response = await call('/', { headers: { Authorization: '' } });
    expect(await response.text()).toBe('index.html');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
  });

  it.each(['/../package.json', '/%2e%2e/package.json', '/main.d.ts', '/api/__proto__', '/api/constructor'])('does not serve %s', async path => {
    expect(await rawStatus(path, { Authorization: 'Bearer ' + token })).toBe(404);
  });

  it('explains missing browser files', async () => {
    await expect(createWebServer({ port: 0, assets: join(assets, 'none') })).rejects.toThrow('web app files are missing');
  });
});

describe('data', () => {
  it('keeps Docker rows when Kubernetes fails', async () => {
    vi.mocked(getRunningPods).mockRejectedValueOnce(new Error('connect refused'));
    vi.mocked(getRunningContainers).mockResolvedValueOnce([{ id: '1', name: 'db', image: 'pg', state: 'running', status: 'Up' }]);
    const body = await (await call('/api/workloads')).json();
    expect(body).toMatchObject({ pods: { items: [], error: 'connect refused' }, containers: { items: [{ name: 'db' }] } });
  });

  it('reads the kubeconfig again only while the cluster is unreachable', async () => {
    expect(await (await call('/api/status')).json()).toMatchObject({ kubernetes: { connected: true, context: 'demo' } });
    expect(forgetKubeConfig).not.toHaveBeenCalled();
    vi.mocked(checkK8sConnection).mockResolvedValueOnce({ connected: false, podCount: null });
    await call('/api/status');
    expect(forgetKubeConfig).toHaveBeenCalledOnce();
  });

  it('lists AI providers without their credentials', async () => {
    const text = await (await call('/api/options')).text();
    expect(JSON.parse(text).providers).toEqual([{ name: 'openai', model: 'gpt' }]);
    expect(text).not.toContain('secret');
  });

  it('reads Pod and container logs', async () => {
    expect(await (await call('/api/logs?kind=pod&namespace=shop&name=api&tail=50')).json()).toEqual({ text: 'pod log' });
    expect(readPodLogs).toHaveBeenCalledWith('api', 'shop', { tail: 50 });
    expect(await (await call('/api/logs?kind=container&name=db')).json()).toEqual({ text: 'container log' });
    expect(readContainerLogs).toHaveBeenCalledWith('db', { tail: 200 });
  });

  it.each(['kind=pod&name=api', 'kind=container&name=../db', 'kind=container&name=db&tail=999999', 'kind=node&name=a'])('rejects the log request %s', async query => {
    expect((await call('/api/logs?' + query)).status).toBe(400);
  });

  it('reports a runtime failure as an error', async () => {
    vi.mocked(readPodLogs).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 404 }));
    const response = await call('/api/logs?kind=pod&namespace=shop&name=gone');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'NotFound (404)' });
  });
});

const lines = async (response: Response) => (await response.text()).trim().split('\n').map(line => JSON.parse(line));

describe('Copilot conversations', () => {
  const ask = async (prompt: string, options: object = {}) => lines(await call('/api/copilot', {
    method: 'POST', body: JSON.stringify({ prompt, ...options }), headers: { 'Content-Type': 'application/json' },
  }));

  it('masks previous container identities when switching targets or following up without one', async () => {
    completion.mockResolvedValueOnce('MASKED_0 exited.');
    const first = await ask('/analyze Container/cache-private', { start: { anonymize: true } });
    const { chatId } = first[0];
    expect(first.at(-1).text).toBe('cache-private exited.');
    await ask('What about cache-private?', { chatId });
    expect(completion.mock.lastCall![0]).toContain('MASKED_0 exited.');
    expect(completion.mock.lastCall![0]).not.toMatch(/cache-private|identities/);
    await ask('/analyze Container/db-private', { chatId });
    expect(completion.mock.lastCall![0]).toContain('What about MASKED_1?');
    expect(completion.mock.lastCall![0]).not.toMatch(/cache-private|db-private|identities/);
    // The initial analysis expires before the question that refers to it.
    for (let i = 0; i < 5; i++) await ask('Continue', { chatId });
    expect(completion.mock.lastCall![0]).toContain('What about MASKED_0?');
    expect(completion.mock.lastCall![0]).not.toContain('cache-private');
  });

  it('remembers successful turns within a chat, excluding local command results and failures', async () => {
    const [first] = await ask('Explain a deployment');
    const { chatId } = first;
    expect(first.type).toBe('chat');
    await ask('/health', { chatId });
    completion.mockRejectedValueOnce(new Error('provider offline'));
    expect((await ask('failed question', { chatId })).at(-1).type).toBe('error');
    await ask('Give an example', { chatId });
    const followUp = completion.mock.lastCall![0];
    expect(followUp).toContain('Explain a deployment');
    expect(followUp).toContain('A deployment manages replicas.');
    expect(followUp).toContain('Give an example');
    expect(followUp).not.toMatch(/failed question|Docker connected/);
    await ask('Why do pods restart?');
    expect(completion.mock.lastCall![0]).toBe('Why do pods restart?');
    expect(runAnalysis).not.toHaveBeenCalled();
  });

  it('keeps only the six most recent exchanges', async () => {
    const [{ chatId }] = await ask('oldest question');
    for (let i = 1; i <= 7; i++) await ask('next question ' + i, { chatId });
    expect(completion.mock.lastCall![0]).not.toContain('oldest question');
    expect(completion.mock.lastCall![0]).toContain('next question 1');
  });

  it('sends the question with selected Docker facts and masks the resource across turns', async () => {
    const target = { kind: 'container', name: 'cache-private' };
    const [{ chatId }] = await ask('Why did cache-private restart?', { start: { target, anonymize: true } });
    expect(completion.mock.lastCall![0]).toContain('"exitCode":137');
    expect(completion.mock.lastCall![0]).toContain('Why did MASKED_0 restart?');
    expect(completion.mock.lastCall![0]).not.toMatch(/cache-private|PRIVATE_VALUE/);
    await ask('Can you clarify?', { chatId });
    expect(completion.mock.lastCall![0]).toContain('Why did MASKED_0 restart?');
    expect(completion.mock.lastCall![0]).not.toContain('cache-private');
  });
});

describe('analyze', () => {
  it('streams progress, then the report with sensitive values masked', async () => {
    vi.mocked(runAnalysis).mockImplementationOnce(async (options: AnalysisOptions) => {
      options.onProgress?.('Reading');
      return { ...report, results: [{ kind: 'Pod', name: 'a', errors: [{ text: 'key hunter2', sensitive: [{ unmasked: 'hunter2', masked: '***' }] }] }] };
    });
    const response = await analyze('{"namespace":"","targetResource":"Pod/a","multiAgent":false}');
    const text = await response.clone().text();
    expect(await lines(response)).toMatchObject([
      { type: 'progress', message: 'Reading' },
      { type: 'result', output: { results: [{ errors: [{ text: 'key ***' }] }] }, tokens: [''] },
    ]);
    expect(text).not.toContain('hunter2');
    expect(runAnalysis).toHaveBeenCalledWith(expect.objectContaining({ namespace: '', targetResource: 'Pod/a', multiAgent: false }));
  });

  it('streams a failure as the last line', async () => {
    vi.mocked(runAnalysis).mockRejectedValueOnce(new Error('no cluster'));
    expect(await lines(await analyze('{}'))).toEqual([{ type: 'error', message: 'no cluster' }]);
  });

  it('cancels the scan when the browser closes the request', async () => {
    const cancelled = Promise.withResolvers<void>();
    vi.mocked(runAnalysis).mockImplementationOnce(({ signal, onProgress }: AnalysisOptions) => new Promise(resolve => {
      signal!.addEventListener('abort', () => { cancelled.resolve(); resolve(report); });
      onProgress?.('Reading');
    }));
    const abort = new AbortController();
    const response = await analyze('{}', { signal: abort.signal });
    await response.body!.getReader().read();
    abort.abort();
    await cancelled.promise;
  });

  it.each([
    { name: 'test provider', body: '{"explain":true,"backend":"noop"}', status: 400 },
    { name: 'unknown options', body: '{"kubeconfig":"/etc/passwd"}', status: 400 },
    { name: 'an invalid target', body: '{"targetResource":"a/b/c"}', status: 400 },
    { name: 'broken JSON', body: '{', status: 400 },
    { name: 'another content type', body: '{}', status: 415, headers: { 'Content-Type': 'text/plain' } },
  ])('rejects $name', async ({ body, status, headers }) => {
    expect((await analyze(body, headers && { headers })).status).toBe(status);
    expect(runAnalysis).not.toHaveBeenCalled();
  });
});
