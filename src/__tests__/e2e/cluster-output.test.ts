import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NAMESPACE, node, object, ownedBy, pod, startFakeCluster, type FakeCluster } from './harness/fake-cluster';

// Runs the compiled CLI against a Kubernetes API served over HTTP. Only the cluster is fake.
let cluster: FakeCluster;
beforeEach(async () => {
  cluster = await startFakeCluster();
  cluster.resources = { nodes: [node('node-1')], pods: [pod('web')] };
});
afterEach(() => cluster.close());

const analyze = (...args: string[]) => cluster.run(['analyze', '-n', NAMESPACE, ...args]);
async function report(...args: string[]) {
  const result = await analyze('-o', 'json', ...args);
  return { ...result, json: JSON.parse(result.stdout) };
}
const texts = (json: any): string[] => json.results.flatMap((row: any) => row.errors.map((error: any) => `${row.kind}/${row.name}: ${error.text}`));

const crashing = { restartCount: 5, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off' } },
  lastState: { terminated: { exitCode: 1, reason: 'Error' } } };
const outOfMemory = { restartCount: 3, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off' } },
  lastState: { terminated: { exitCode: 137, reason: 'OOMKilled' } } };
const badImage = { state: { waiting: { reason: 'ImagePullBackOff', message: 'cannot pull example.com/app:1' } } };

describe('findings', () => {
  it('reports a healthy namespace as healthy', async () => {
    const { json, exitCode } = await report();
    expect(json).toMatchObject({ status: 'OK', results: [], errors: [], coverage: { status: 'complete' } });
    expect(exitCode).toBe(0);
    expect((await analyze()).stdout).toContain('No problems detected');
  });

  it.each([
    ['a crash loop', crashing, 'CrashLoopBackOff'],
    ['an out-of-memory kill', outOfMemory, 'exit 137 OOMKilled'],
    ['an image that cannot be pulled', badImage, 'ImagePullBackOff'],
  ])('names the failing pod and cause for %s', async (_name, container, cause) => {
    cluster.resources.pods.push(pod('broken', container));
    const { json, exitCode } = await report();
    expect(texts(json).some(text => text.startsWith('Pod/broken: ') && text.includes(cause))).toBe(true);
    expect(texts(json).filter(text => text.includes('/web'))).toEqual([]);
    expect(json).toMatchObject({ status: 'ProblemDetected', coverage: { status: 'complete' } });
    expect(exitCode).toBe(0);
  });

  it('reports the same findings as text and JSON', async () => {
    cluster.resources.pods.push(pod('broken', crashing), pod('image', badImage));
    const [{ json }, text] = await Promise.all([report(), analyze()]);
    expect(json.counts.visible).toBe(texts(json).length);
    for (const row of json.results) {
      expect(text.stdout).toContain(`${row.kind}/${row.name}`);
      for (const error of row.errors) expect(text.stdout).toContain(error.text);
    }
  });

  it('ignores the failed attempt of a Job that succeeded and keeps one that did not', async () => {
    const failed = { state: { terminated: { exitCode: 1, reason: 'Error' } } };
    const job = (name: string, type: string) => object(name, { spec: { completions: 1 }, status: { conditions: [{ type, status: 'True' }] } });
    cluster.resources.jobs = [job('recovered', 'Complete'), job('lost', 'Failed')];
    cluster.resources.pods = ['recovered', 'lost'].map(name =>
      pod(`${name}-1`, failed, { phase: 'Failed', ownerReferences: ownedBy('Job', name) }));
    const { json } = await report('-f', 'Pod');
    expect(texts(json).join('\n')).toContain('Pod/lost-1');
    expect(texts(json).join('\n')).not.toContain('Pod/recovered-1');
  });

  it('reads every page of a long list', async () => {
    cluster.pageSize = 7;
    cluster.resources.pods = Array.from({ length: 30 }, (_, i) => pod(`web-${i}`));
    cluster.resources.pods.push(pod('last', badImage));
    const { json } = await report('-f', 'Pod');
    expect(texts(json).join('\n')).toContain('Pod/last');
    expect(json.coverage.checks[0]).toMatchObject({ analyzerId: 'Pod', checkedResources: 31 });
  });

  it('leaves out other namespaces', async () => {
    cluster.resources.pods.push(pod('elsewhere', crashing, { namespace: 'other' }));
    expect((await report()).json.results).toEqual([]);
  });
});

describe('an unreliable API server', () => {
  it.each([
    ['a refused read', { status: 403 }],
    ['a server error', { status: 500 }],
    ['a reply that is not JSON', { body: '<html>proxy login</html>' }],
    ['a reply without items', { body: '{"kind":"ServiceList","apiVersion":"v1"}' }],
  ])('keeps other findings and reports incomplete coverage after %s', async (_name, reply) => {
    cluster.resources.pods.push(pod('broken', crashing));
    cluster.replies.services = reply;
    const { json, exitCode } = await report();
    expect(texts(json).join('\n')).toContain('Pod/broken');
    expect(json.coverage.status).toBe('partial');
    expect(json.coverage.checks.filter((check: any) => check.outcome === 'failed').map((check: any) => check.analyzerId)).toEqual(['Service']);
    expect(exitCode).toBe(1);
  });

  it('never calls a cluster healthy when nothing could be read', async () => {
    for (const name of ['pods', 'services', 'nodes', 'deployments', 'persistentvolumeclaims']) cluster.replies[name] = { status: 503 };
    const [{ json, exitCode }, text] = await Promise.all([report(), analyze()]);
    expect(json.status).not.toBe('OK');
    expect(json.coverage.status).toBe('failed');
    expect(text.stdout).not.toContain('No problems detected');
    expect([exitCode, text.exitCode]).toEqual([1, 1]);
  });

  it('gives up on a read that never answers and keeps the rest', async () => {
    cluster.resources.pods.push(pod('broken', crashing));
    cluster.replies.services = 'hang';
    const { json, exitCode } = await report();
    expect(texts(json).join('\n')).toContain('Pod/broken');
    expect(json.coverage.status).toBe('partial');
    expect(exitCode).toBe(1);
  }, 30_000);
});

describe('explanations', () => {
  // These need python3, which runs the council. No model is contacted.
  it.each([
    ['a crash loop', crashing, /CrashLoopBackOff/, /kubectl logs broken -c app -n demo --previous/],
    ['an out-of-memory kill', outOfMemory, /OOMKilled/, /memory/i],
  ])('explains %s for the container that failed', async (_name, container, cause, advice) => {
    cluster.resources.pods.push(pod('broken', container));
    const { json } = await report('--explain', '--multi-agent');
    expect(json.explanation.status).toBe('completed');
    const [row] = json.results;
    expect(row.consensus.rootCause).toMatch(cause);
    expect(row.consensus.rootCause).toContain("'app'");
    expect(JSON.stringify(row.consensus.bestSolution)).toMatch(advice);
    expect(json.explanation.explainedFindingIds.sort()).toEqual(row.errors.map((error: any) => error.findingId).sort());
  });
});

describe('invalid input', () => {
  it.each([
    [['-o', 'yaml'], /format/i],
    [['-f', 'Nonsense'], /Nonsense/],
    [['-m', 'lots'], /concurrency/i],
    [['-m', '0'], /concurrency/i],
    [['--council-timeout', 'soon'], /timeout/i],
    [['--kubecontext', 'missing'], /missing/],
  ])('rejects %j without a clean result', async (args, message) => {
    const { stdout, stderr, exitCode } = await analyze(...args);
    expect(exitCode).toBe(1);
    expect(stdout + stderr).toMatch(message);
    expect(stdout).not.toContain('No problems detected');
    expect(stderr).not.toMatch(/^\s+at /m);
  });
});
