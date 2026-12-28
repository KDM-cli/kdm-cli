import { describe, expect, it } from 'vitest';
import type { AnalysisOutput, DiagnosticResourceRef } from '../analysis/types';
import { confirmFix, followFix } from '../remediation/fix';

const target = { kind: 'Deployment', name: 'api', namespace: 'shop', uid: 'd1' };
const ref = (kind: string, name: string, uid: string) => ({ runtime: 'kubernetes', clusterId: 'c1', apiVersion: 'v1', kind, name, namespace: 'shop', uid }) as DiagnosticResourceRef;
const report = (change: object = {}) => ({
  status: 'OK', problems: 0, results: [], errors: [], findings: [], coverage: { status: 'complete', checks: [], limitations: [] },
  scope: { runtime: 'kubernetes', clusterId: 'c1', context: 'demo' }, target: ref('Deployment', 'api', 'd1'), ...change,
}) as unknown as AnalysisOutput;
const applied = { verified: true, message: 'Resolved', target };

describe('followFix', () => {
  it('follows the controller when a rollout replaces the scanned Pod', () => {
    expect(followFix(report({ target: ref('Pod', 'api-1', 'p1') }), { filters: ['Pod'], targetResource: 'Pod/api-1' }, target))
      .toMatchObject({ targetResource: 'Deployment/api', filters: ['Deployment'], expectedTargetUid: 'd1', namespace: 'shop' });
  });

  it('keeps the options of a scan without a target', () => {
    const options = { namespace: '' };
    expect(followFix(report({ target: undefined }), options, target)).toBe(options);
  });
});

describe('confirmFix', () => {
  const finding = (severity: string) => ({ severity, subject: ref('Pod', 'api-2', 'p2'), relatedResources: [ref('Deployment', 'api', 'd1')] });
  it.each([
    ['a clean complete scan', {}, 'resolved'],
    ['only information', { findings: [finding('info')] }, 'resolved'],
    ['a finding on an owned Pod', { findings: [finding('error')] }, 'remaining'],
    ['an incomplete scan', { coverage: { status: 'partial', checks: [], limitations: [] } }, 'incomplete'],
    ['another cluster', { scope: { runtime: 'kubernetes', clusterId: 'c2', context: 'demo' } }, 'incomplete'],
    ['a replaced resource', { target: ref('Deployment', 'api', 'd2') }, 'incomplete'],
  ])('reads %s correctly', (_, fresh, status) => {
    expect(confirmFix(report(), report(fresh), applied).status).toBe(status);
  });

  it('never upgrades a fix that was not verified', () => {
    expect(confirmFix(report(), report(), { ...applied, verified: false, message: 'Not healthy' })).toEqual({ status: 'unverified', text: 'Not healthy' });
  });
});
