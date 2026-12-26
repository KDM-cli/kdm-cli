import { tokenMeter } from '../analysis/token-usage';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registry, PodAnalyzer, DeploymentAnalyzer } from '../analyzers';
import type { AnalyzerResult } from '../analyzers/types';
import { explainSingleResult, runAnalysis } from '../analysis/analysis';
import { clearConfig, setAIConfig, setCacheConfig } from '../config/store';
import { buildPrompt, buildDefaultPrompt } from '../ai/prompts';
import { anonymize, deanonymize } from '../utils/text';

vi.mock('conf', () => {
  const mockConfigStore = new Map<string, any>();
  const mockConfInstance = {
    get store() {
      return Object.fromEntries(mockConfigStore.entries());
    },
    set: vi.fn((key, val) => {
      mockConfigStore.set(key, val);
    }),
    get: vi.fn((key) => mockConfigStore.get(key)),
    delete: vi.fn((key) => {
      mockConfigStore.delete(key);
    }),
    clear: vi.fn(() => {
      mockConfigStore.clear();
    }),
  };
  return {
    default: class MockConf {
      constructor() {
        return mockConfInstance;
      }
    },
  };
});

vi.mock('../kubernetes/resources', () => ({
  listPods: vi.fn(async () => []),
  listDeployments: vi.fn(async () => []),
  listServices: vi.fn(async () => []),
  listPersistentVolumeClaims: vi.fn(async () => []),
  listNodes: vi.fn(async () => []),
  listReplicaSets: vi.fn(async () => []),
  listStatefulSets: vi.fn(async () => []),
  listDaemonSets: vi.fn(async () => []),
  listJobs: vi.fn(async () => []),
  listCronJobs: vi.fn(async () => []),
  listIngresses: vi.fn(async () => []),
  listConfigMaps: vi.fn(async () => []),
  listHPAs: vi.fn(async () => []),
  listPDBs: vi.fn(async () => []),
  listNetworkPolicies: vi.fn(async () => []),
  listEvents: vi.fn(async () => []),
  listStorageClasses: vi.fn(async () => []),
  listGatewayClasses: vi.fn(async () => []),
  listGateways: vi.fn(async () => []),
  listHTTPRoutes: vi.fn(async () => []),
  readEndpoints: vi.fn(async () => undefined),
  readPodLog: vi.fn(async () => ''),
  labelsToSelector: (labels: Record<string, string> = {}) =>
    Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(','),
}));

const mockCache = {
  name: 'file',
  configure: vi.fn(),
  store: vi.fn(),
  load: vi.fn(async () => null),
  list: vi.fn(async () => []),
  remove: vi.fn(),
  exists: vi.fn(async () => false),
  purge: vi.fn(),
};

vi.mock('../cache', () => ({
  createCacheProvider: vi.fn(() => mockCache),
}));

describe('AI Explain Mode', () => {
  beforeEach(() => {
    clearConfig();
    registry.clear();
    registry.register(PodAnalyzer);
    registry.register(DeploymentAnalyzer);
  });

  const createMockAnalyzer = (name: string, podName: string, errors: string[]) => ({
    name,
    analyze: async () => [{
      kind: 'Pod',
      name: podName,
      namespace: 'default',
      errors: errors.map((text) => ({ text })),
    }],
  });

  it.each(['ollama', 'openai'])('sends compact, scoped requests to %s and restores evidence references', async backend => {
    setAIConfig({ providers: [{ name: backend, model: 'test', password: 'test' }] });
    const id = 'a'.repeat(64);
    const error = { text: 'OOMKilled', container: 'worker', evidenceIds: [id] };
    const result: AnalyzerResult = { kind: 'Pod', name: 'api', namespace: 'demo', errors: [error, error] };
    const answer = 'Evidence: OOMKilled [E1] [E9]';
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(
      backend === 'ollama'
        ? { response: answer, prompt_eval_count: 180, eval_count: 85 }
        : { choices: [{ message: { content: answer } }], usage: { prompt_tokens: 180, completion_tokens: 85, total_tokens: 265 } }
    ));
    try {
      const onProgress = vi.fn();
      await explainSingleResult({ result, backend, onProgress, language: 'Hindi', shouldAnonymize: true, noCache: true });
      expect(request).toHaveBeenCalledTimes(1);
      expect(onProgress).toHaveBeenCalledWith(expect.stringContaining('input tokens (estimated)'));
      expect(tokenMeter(result)).toBe('Tokens  180 in · 85 out · 265 total');
      const body = JSON.parse(String(request.mock.calls[0][1]?.body));
      const prompt = body.prompt ?? body.messages[0].content;
      expect(prompt).toContain('Hindi');
      expect(prompt).toContain('container=MASKED_');
      expect(prompt).not.toContain(id);
      expect(prompt).not.toContain('worker');
      expect(prompt.match(/OOMKilled/g)).toHaveLength(1);
      expect(body.options?.num_predict ?? body.max_tokens).toBe(1024);
      expect(body.options?.temperature ?? body.temperature).toBe(0.2);
      expect(result.details).toBe('Evidence: OOMKilled [' + id + '] [unverified citation]');
    } finally {
      request.mockRestore();
    }
  });

  it('stops fresh calls on HTTP 429, still uses cache and retries on the next scan', async () => {
    setCacheConfig({ type: 'file', enabled: true });
    setAIConfig({ providers: [{ name: 'openai', password: 'test', model: 'test' }] });
    const filters = ['Alpha', 'Beta', 'Gamma'];
    for (const name of filters) registry.register(createMockAnalyzer(name, name, ['Unavailable']));
    vi.mocked(mockCache.load).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(JSON.stringify({ version: 1, text: 'cached answer' }));
    const request = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('private detail', { status: 429 }))
      .mockResolvedValue(Response.json({ choices: [{ message: { content: 'recovered' } }] }));
    try {
      const options = { filters, explain: true, backend: 'openai' };
      const output = await runAnalysis(options);
      expect(request).toHaveBeenCalledTimes(1);
      expect(output.problems).toBe(3);
      expect(output.explanation?.status).toBe('partial');
      expect(output.explanation?.limitations.join()).toContain('rate limit');
      expect(output.results[1].details).toBe('cached answer');
      expect(output.results[2].fallbackReason).toContain('rate limit');
      expect(JSON.stringify(output)).not.toContain('private detail');
      const retry = await runAnalysis({ ...options, filters: ['Alpha'], noCache: true });
      expect(retry.results[0].details).toBe('recovered');
    } finally {
      request.mockRestore();
    }
  });

  it('skips AI when no analyzer results exist', async () => {
    const output = await runAnalysis({
      filters: ['Pod'],
      explain: true,
      backend: 'noop',
    });
    expect(output.status).toBe('OK');
    expect(output.results).toEqual([]);
  });

  it('enriches results with details when --explain is used with noop provider', async () => {
    setAIConfig({ providers: [{ name: 'noop', model: '' }] });

    const errorAnalyzer = createMockAnalyzer('TestPod', 'crash-pod', ['CrashLoopBackOff: back-off restarting failed container']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({
      filters: ['TestPod'],
      explain: true,
      backend: 'noop',
    });

    expect(output.status).toBe('ProblemDetected');
    expect(output.results[0].details).toBe('noop completion explanation');
  });

  it('uses --backend override instead of default provider', async () => {
    setAIConfig({
      providers: [{ name: 'noop', model: '' }],
      defaultProvider: 'openai',
    });

    const errorAnalyzer = createMockAnalyzer('TestBackend', 'test-pod', ['Error']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({
      filters: ['TestBackend'],
      explain: true,
      backend: 'noop',
    });

    expect(output.results[0].details).toBe('noop completion explanation');
  });

  it('preserves findings when the selected provider cannot be created', async () => {
    const errorAnalyzer = createMockAnalyzer('TestMissing', 'test', ['Error']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({ filters: ['TestMissing'], explain: true, backend: 'nonexistent-provider' });
    expect(output.explanation?.status).toBe('failed');
    expect(output.findings?.[0].text).toBe('Error');
  });

  it('includes details in JSON output when --explain is used', async () => {
    setAIConfig({ providers: [{ name: 'noop', model: '' }] });

    const errorAnalyzer = createMockAnalyzer('TestJson', 'json-pod', ['Error']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({
      filters: ['TestJson'],
      explain: true,
      backend: 'noop',
      output: 'json',
    });

    expect(output.results[0].details).toBeDefined();
    expect(typeof output.results[0].details).toBe('string');
  });

  it('does not add details when --explain is not set', async () => {
    const errorAnalyzer = createMockAnalyzer('NoExplain', 'pod-1', ['Error']);
    registry.register(errorAnalyzer);

    const steps: string[] = [];
    const output = await runAnalysis({ filters: ['NoExplain'], onProgress: message => steps.push(message) });
    expect(steps).toEqual([
      expect.stringContaining('Reading Kubernetes resources'),
      expect.stringContaining('0/1 checks finished'),
      expect.stringContaining('1/1 checks finished'),
      expect.stringContaining('Reviewing findings'),
    ]);
    expect(tokenMeter(output.results[0])).toBeUndefined();
    expect(output.results[0].details).toBeUndefined();
  });

  it('anonymizes and deanonymizes error text when anonymize: true is used', async () => {
    setAIConfig({ providers: [{ name: 'noop', model: '' }] });
    const errorAnalyzer = createMockAnalyzer('TestAnonymize', 'sensitive-pod', ['Error in sensitive-pod']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({
      filters: ['TestAnonymize'],
      explain: true,
      backend: 'noop',
      anonymize: true,
    });

    expect(output.results[0].details).toBeDefined();
  });

  it('loads explanation from cache when cache hit occurs', async () => {
    setCacheConfig({ type: 'file', enabled: true });
    vi.mocked(mockCache.load).mockResolvedValueOnce(JSON.stringify({ version: 1, text: 'cached explanation' }));

    setAIConfig({ providers: [{ name: 'noop', model: '' }] });
    const errorAnalyzer = createMockAnalyzer('TestCache', 'cache-pod', ['Error']);
    registry.register(errorAnalyzer);

    const output = await runAnalysis({
      filters: ['TestCache'],
      explain: true,
      backend: 'noop',
    });

    expect(output.results[0].details).toBe('cached explanation');
    expect(tokenMeter(output.results[0])).toContain('0 new tokens');
  });
});

describe('Prompt Building', () => {
  it('builds a default prompt with language and failure text', () => {
    const prompt = buildDefaultPrompt({ failureText: 'OOMKilled', language: 'english' });
    expect(prompt).toContain('OOMKilled');
    expect(prompt).toContain('english');
    expect(prompt).toContain('root cause');
    expect(prompt).toMatch(/Finding:.*\nEvidence:.*\nLikely cause:.*\nUncertainty:.*\nNext steps:/);
    expect(prompt).toContain('short paragraphs');
    expect(prompt).toContain('verify recovery');
    expect(prompt.length).toBeLessThan(950);
  });

  it.each([
    { lang: 'spanish', failureText: 'CrashLoopBackOff' },
    { lang: 'french', failureText: 'ImagePullBackOff' },
  ])('builds prompt for language $lang', ({ lang, failureText }) => {
    const prompt = buildPrompt({ failureText, language: lang });
    expect(prompt).toContain(failureText);
    expect(prompt).toContain(lang);
  });
});

describe('Text Anonymization', () => {
  it('replaces K8s resource names with masked placeholders', () => {
    const result = anonymize('Pod my-app-6d8f7b crashed in kube-system');
    expect(result.text).toContain('MASKED_');
    expect(result.text).not.toContain('my-app-6d8f7b');
    expect(result.mapping.length).toBeGreaterThan(0);
  });

  it('restores original names from masked text', () => {
    const result = anonymize('Pod my-app-6d8f7b crashed');
    const restored = deanonymize('MASKED_0 is the problem', result.mapping);
    expect(restored).toContain('my-app-6d8f7b');
  });

  it('handles text with no K8s resource names', () => {
    const result = anonymize('simple text');
    expect(result.text).toBe('simple text');
    expect(result.mapping).toEqual([]);
  });
});
