import { afterEach, describe, expect, it, vi } from 'vitest';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import * as kube from '../../kubernetes/client';
import { registry } from '../../analyzers';
import { runAnalysis } from '../../analysis/analysis';
import { activeExclusions } from '../../analysis/exclusions';
import { describeSchema } from '../../kubernetes/api-reference';
import { anonymize, deanonymize } from '../../utils/text';
import type { AnalyzerContext } from '../../analyzers/types';
import * as factory from '../../ai/factory';
import * as cache from '../../cache';

const saved = registry.list();
afterEach(() => {
  registry.clear();
  saved.forEach(analyzer => registry.register(analyzer));
  vi.restoreAllMocks();
});

function fixture(clusterId = 'cluster', reason = 'db unavailable', replicas = 1) {
  registry.clear();
  registry.register({ name: 'Pod', async analyze(context: AnalyzerContext) {
    context.clientSession!.onResolve!({ context: 'example', clusterId });
    const item = context.evidence!.record({ kind: 'Pod', apiVersion: 'v1', name: 'db', namespace: 'demo',
      collector: 'list', fieldPath: 'items' }, new Date().toISOString(), 'available', { replicas });
    context.onEvidence!(item!);
    return [{ kind: 'Pod', name: 'db', namespace: 'demo', errors: [
      { code: 'down', text: reason }, { code: 'warning', text: 'independent warning password=supersecret' },
    ] }];
  } });
}
const options = { filters: ['Pod'], backend: 'noop', noCache: true, anonymize: true };

describe('Step 5 report projection', () => {
  it('suppresses only matching visible failures before model calls and retains all audit evidence', async () => {
    fixture();
    const complete = vi.fn().mockResolvedValue('Explanation');
    const client = vi.spyOn(factory, 'createAIClient').mockResolvedValue({ getCompletion: complete } as never);
    const first = await runAnalysis(options);
    expect(client).not.toHaveBeenCalled();
    const exclusions = first.results[0].errors.map(error => ({ fingerprint: error.fingerprint!, reason: 'planned maintenance' }));
    const partial = await runAnalysis({ ...options, explain: true, exclusions: exclusions.slice(0, 1) });
    expect(partial.counts).toEqual({ total: 2, visible: 1, suppressed: 1 });
    expect(complete.mock.calls[0][0]).not.toContain(first.results[0].errors[0].text);
    expect(complete.mock.calls[0][0]).not.toContain('supersecret');
    expect(partial.explanation?.explainedFindingIds).toEqual([partial.results[0].errors[0].findingId]);
    client.mockClear();
    const hidden = await runAnalysis({ ...options, explain: true, exclusions });
    expect(client).not.toHaveBeenCalled();
    expect(hidden.status).toBe('ProblemDetected');
    expect(hidden.results).toEqual([]);
    expect(hidden.evidence).toEqual(first.evidence?.map(item => expect.objectContaining({ id: item.id })));
    expect(hidden.explanation?.status).toBe('skipped');
    fixture('cluster', 'updated observation');
    expect((await runAnalysis({ ...options, exclusions })).problems).toBe(0);
    fixture('elsewhere');
    expect((await runAnalysis({ ...options, exclusions })).problems).toBe(2);
  });

  it('validates date-only UTC, exact expiry, mandatory reasons and duplicate rules', () => {
    const entry = { fingerprint: 'v1:' + '0'.repeat(64), reason: 'maintenance', expiresAt: '2026-12-11' };
    expect(activeExclusions([entry], Date.parse('2026-12-11T23:59:59Z')).size).toBe(1);
    expect(activeExclusions([entry], Date.parse('2026-12-12T00:00:00Z')).size).toBe(0);
    for (const entries of [[{ ...entry, expiresAt: '2026-02-30' }], [{ ...entry, reason: ' ' }], [entry, entry]]) {
      expect(() => activeExclusions(entries)).toThrow();
    }
  });

  it('matches longest literal identities and DNS segments while preserving unrelated words', () => {
    const result = anonymize('db-api.demo.svc db database db-api', ['db', 'demo', 'db-api']);
    expect(result.text).toBe('MASKED_0.MASKED_1.svc MASKED_2 database MASKED_0');
    expect(deanonymize(result.text, result.mapping)).toBe('db-api.demo.svc db database db-api');
  });

  it('traverses local schema references and arrays and stops at missing paths and cycles', () => {
    const definitions = { Root: { properties: { pods: { items: { $ref: '#/definitions/Pod' } } } },
      Pod: { properties: { phase: { description: 'Observed phase' } } }, Cycle: { $ref: '#/definitions/Cycle' } };
    expect(describeSchema(definitions, 'Root', ['pods', 'phase'])).toBe('Observed phase');
    expect(describeSchema(definitions, 'Root', ['missing'])).toBeUndefined();
    expect(describeSchema(definitions, 'Cycle')).toBeUndefined();
  });

  it('requests the cluster schema once only when needed and retains findings after denial', async () => {
    fixture();
    const config = { getCurrentCluster: () => ({ server: 'https://test.invalid' }),
      applyToHTTPSOptions: vi.fn(async () => {}) };
    vi.spyOn(kube, 'getKubeConfig').mockReturnValue(config as never);
    let statusCode = 200;
    const get = vi.spyOn(https, 'get').mockImplementation(((url: URL, options: https.RequestOptions, callback: Function) => {
      expect(url.pathname).toBe('/openapi/v2');
      expect(options.signal).toBeDefined();
      const schema = { definitions: { Pod: { description: 'A Pod reference.',
        'x-kubernetes-group-version-kind': [{ group: '', version: 'v1', kind: 'Pod' }] } } };
      callback(Object.assign(Readable.from([Buffer.from(JSON.stringify(schema))]), { statusCode }));
      return new EventEmitter();
    }) as typeof https.get);
    await runAnalysis(options);
    expect(get).not.toHaveBeenCalled();
    const documented = await runAnalysis({ ...options, withDocs: true });
    expect(documented.documentation).toBe('available');
    expect(documented.results[0].errors[0].kubernetesDoc).toContain('A Pod reference');
    expect(get).toHaveBeenCalledTimes(1);
    statusCode = 403;
    const denied = await runAnalysis({ ...options, withDocs: true });
    expect(denied.documentation).toBe('unavailable');
    expect(denied.problems).toBe(2);
    expect(denied.coverage?.status).toBe('complete');
  });

  it('reads cache before provider creation and rejects corrupt or stale entries', async () => {
    fixture();
    const entries = new Map<string, string>();
    const complete = vi.fn().mockResolvedValue('Safe explanation');
    vi.spyOn(factory, 'createAIClient').mockResolvedValue({ getCompletion: complete } as never);
    vi.spyOn(cache, 'createCacheProvider').mockReturnValue({
      load: async (key: string) => entries.get(key) ?? null,
      store: async (key: string, value: string) => entries.set(key, value),
    } as never);
    const config = { ...options, explain: true, noCache: false, model: 'first' };
    await runAnalysis(config);
    await runAnalysis(config);
    expect(complete).toHaveBeenCalledTimes(1);
    for (const key of entries.keys()) entries.set(key, 'corrupt');
    await runAnalysis(config);
    await runAnalysis({ ...config, model: 'second' });
    await runAnalysis({ ...config, language: 'French' });
    fixture('cluster', 'db unavailable', 2);
    await runAnalysis(config);
    expect(complete).toHaveBeenCalledTimes(5);
  });
});
