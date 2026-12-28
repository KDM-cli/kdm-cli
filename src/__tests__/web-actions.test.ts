import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAnalysis } from '../analysis/analysis';
import type { AnalysisOutput } from '../analysis/types';
import { getDockerClient } from '../docker/client';
import { getK8sApi } from '../kubernetes/client';
import { applyGuidedFix, prepareGuidedFix, previewGuidedFix } from '../remediation/guided-fix';
import { FixError } from '../remediation/workload-fix';
import { analyzeTask, applyTask, openFix, restart, reviewFix, type StreamMessage, type StreamTask } from '../server/web-actions';

vi.mock('../analysis/analysis', () => ({ runAnalysis: vi.fn() }));
vi.mock('../kubernetes/client', () => ({ getK8sApi: vi.fn() }));
vi.mock('../docker/client', () => ({ getDockerClient: vi.fn() }));
vi.mock('../remediation/guided-fix', () => ({ prepareGuidedFix: vi.fn(), previewGuidedFix: vi.fn(), applyGuidedFix: vi.fn() }));

const target = { kind: 'Deployment', name: 'api', namespace: 'shop', uid: 'u1' };
const scope = { runtime: 'kubernetes' as const, clusterId: 'c1', context: 'demo' };
const report = (change: Partial<AnalysisOutput> = {}): AnalysisOutput => ({
  status: 'ProblemDetected', problems: 1, errors: [], scope,
  results: [{ kind: 'Service', name: 'api', errors: [{ text: 'token hunter2 is wrong', findingId: 'f1', sensitive: [{ unmasked: 'hunter2', masked: '***' }] }] }], ...change,
});
const healthy = report({ status: 'OK', problems: 0, results: [], findings: [], coverage: { status: 'complete', checks: [], limitations: [] } });
const draft = { context: 'demo', target, warning: 'w', note: 'KDM has no known value for this finding, so press e or c first for advice.',
  summary: 'token hunter2 is wrong', prompt: 'p', current: '1', suggested: '' };

/** Runs a task and collects what the browser receives. */
async function collect(task: StreamTask, signal = new AbortController().signal) {
  const messages: StreamMessage[] = [];
  await task(message => messages.push(message), signal);
  return messages;
}

/** Scans, then opens a fix for the first finding. */
async function open(change: object = {}) {
  vi.mocked(prepareGuidedFix).mockResolvedValue({ ...draft, ...change });
  vi.mocked(runAnalysis).mockResolvedValueOnce(report());
  const [result] = await collect(analyzeTask({ namespace: 'shop' }));
  if (result.type !== 'result') throw new Error('no report');
  return { scanId: result.scanId, fix: await openFix({ scanId: result.scanId, result: 0, finding: 0 }) };
}

const review = (fixId: string, input = '2') => reviewFix({ fixId, input });

beforeEach(() => {
  vi.mocked(previewGuidedFix).mockImplementation(async (_draft, input) => ({ input, field: 'spec.replicas', old: '1', value: '•••', destructive: false }));
  vi.mocked(applyGuidedFix).mockResolvedValue({ verified: true, target });
});
afterEach(() => vi.resetAllMocks());

describe('fix', () => {
  it('fixes the original finding, but shows it with sensitive values masked and without terminal keys', async () => {
    const { fix } = await open();
    expect(vi.mocked(prepareGuidedFix).mock.calls[0][2].text).toContain('hunter2');
    expect(JSON.stringify(fix)).not.toContain('hunter2');
    expect(fix.note).toContain('scan with an AI explanation first for advice');
  });

  it('applies the reviewed value once and confirms it with a new scan', async () => {
    const { fix } = await open();
    const { reviewId } = await review(fix.fixId, ' 2 ');
    vi.mocked(runAnalysis).mockResolvedValueOnce(healthy);
    const messages = await collect(applyTask({ fixId: fix.fixId, reviewId }));
    expect(vi.mocked(applyGuidedFix).mock.calls[0][1]).toBe('2');
    expect(messages.at(-1)).toMatchObject({ type: 'result', outcome: { resolved: true } });
    expect(runAnalysis).toHaveBeenLastCalledWith(expect.objectContaining({ kubecontext: 'demo', expectedClusterId: 'c1', explain: false }));
    expect(() => applyTask({ fixId: fix.fixId, reviewId })).toThrow('expired');
  });

  it('keeps a secret exactly as typed and never sends it back', async () => {
    const { fix } = await open({ secret: true });
    const answer = await review(fix.fixId, ' pass word ');
    expect(vi.mocked(previewGuidedFix).mock.calls[0][1]).toBe(' pass word ');
    expect(JSON.stringify(answer)).not.toContain('pass word');
  });

  it('accepts only the latest review', async () => {
    const { fix } = await open();
    const first = await review(fix.fixId, '2');
    const second = await review(fix.fixId, '3');
    expect(() => applyTask({ fixId: fix.fixId, reviewId: first.reviewId })).toThrow('Preview the exact change');
    vi.mocked(previewGuidedFix).mockRejectedValueOnce(new FixError('bad value'));
    await expect(review(fix.fixId, 'x')).rejects.toMatchObject({ status: 409, message: 'bad value' });
    expect(() => applyTask({ fixId: fix.fixId, reviewId: second.reviewId })).toThrow('Preview the exact change');
    expect(applyGuidedFix).not.toHaveBeenCalled();
  });

  it('finishes an approved change after the browser has gone', async () => {
    const { fix } = await open();
    const { reviewId } = await review(fix.fixId);
    vi.mocked(runAnalysis).mockResolvedValueOnce(healthy);
    await collect(applyTask({ fixId: fix.fixId, reviewId }), AbortSignal.abort());
    expect(applyGuidedFix).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'the workload is not healthy', apply: async () => ({ verified: false, target }), text: 'has not passed verification' },
    { name: 'applying fails', apply: async () => { throw new FixError('Resource changed.'); }, text: 'Resolution unverified. Resource changed.' },
  ])('does not claim success when $name', async ({ apply, text }) => {
    const { fix } = await open();
    const { reviewId } = await review(fix.fixId);
    vi.mocked(applyGuidedFix).mockImplementationOnce(apply);
    vi.mocked(runAnalysis).mockResolvedValueOnce(healthy);
    const last = (await collect(applyTask({ fixId: fix.fixId, reviewId }))).at(-1);
    expect(last).toMatchObject({ type: 'result', outcome: { resolved: false, text: expect.stringContaining(text) } });
  });

  it('reports a change whose scan failed as unverified', async () => {
    const { fix } = await open();
    const { reviewId } = await review(fix.fixId);
    vi.mocked(runAnalysis).mockRejectedValueOnce(new Error('no cluster'));
    expect((await collect(applyTask({ fixId: fix.fixId, reviewId }))).at(-1)).toEqual({
      type: 'error', message: 'The change was applied, but its result is unverified. The scan afterwards failed: no cluster',
    });
  });

  it('refuses unknown reports and findings', async () => {
    const { scanId } = await open();
    await expect(openFix({ scanId: crypto.randomUUID(), result: 0, finding: 0 })).rejects.toMatchObject({ status: 410 });
    await expect(openFix({ scanId, result: 0, finding: 5 })).rejects.toMatchObject({ status: 404 });
  });
});

describe('restart', () => {
  it('deletes a Pod and restarts a container', async () => {
    const deleteNamespacedPod = vi.fn();
    const container = { restart: vi.fn() };
    const getContainer = vi.fn(() => container);
    vi.mocked(getK8sApi).mockReturnValue({ deleteNamespacedPod } as never);
    vi.mocked(getDockerClient).mockReturnValue({ getContainer } as never);
    expect(await restart({ kind: 'pod', name: 'api-1', namespace: 'shop' })).toEqual({ message: 'Pod api-1 deleted. A controller may recreate it.' });
    expect(deleteNamespacedPod).toHaveBeenCalledWith({ name: 'api-1', namespace: 'shop' });
    await restart({ kind: 'container', name: 'db' });
    expect(getContainer).toHaveBeenCalledWith('db');
    expect(container.restart).toHaveBeenCalledOnce();
  });

  it.each([{ kind: 'pod', name: 'a' }, { kind: 'container', name: '../a' }, { kind: 'node', name: 'a' }, {}])('rejects %j', async input => {
    await expect(restart(input)).rejects.toThrow();
    expect(getK8sApi).not.toHaveBeenCalled();
  });
});
