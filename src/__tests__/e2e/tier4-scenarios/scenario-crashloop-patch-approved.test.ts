import React from 'react';
import { createTwoFilesPatch } from 'diff';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  renderTUI,
  MockClusterEnvironment,
  CodebaseInvestigatorAgent,
  ToolConfirmationQueueView,
  type ConfirmationRequest,
  type ConfirmationDecision,
} from '../harness';
import { executeRemediationCommand, RemediationAuditTrail } from '../../../remediation/executor';

async function approveRemediation(confirmationRequest: ConfirmationRequest): Promise<ConfirmationDecision | null> {
  let userDecision: ConfirmationDecision | null = null;
  const { sendKey, wait, unmount, getCleanOutput } = renderTUI(
    React.createElement(ToolConfirmationQueueView, {
      request: confirmationRequest,
      onDecision: (d: ConfirmationDecision) => { userDecision = d; },
    })
  );
  await wait();
  expect(getCleanOutput()).toContain('MEDIUM RISK ACTION REQUIRED');
  expect(getCleanOutput()).toContain('Apply secretKeyRef patch');
  sendKey('y');
  await wait(50);
  unmount();
  return userDecision;
}

describe('Tier 4: Scenario 2 — Incident Triage: CrashLoopBackOff Pod Remediation with Approved Manifest Patch', () => {
  let cluster: MockClusterEnvironment | null = null;

  afterEach(() => {
    if (cluster) {
      cluster.reset();
      cluster = null;
    }
    MockClusterEnvironment.resetActive();
    vi.restoreAllMocks();
  });

  it('executes full automated remediation cycle: triage -> diff -> approval -> execution -> audit', async () => {
    const podName = 'auth-api-v2-7c91';
    const namespace = 'auth';
    cluster = new MockClusterEnvironment().setCrashLoopBackOffScenario(podName, namespace).install();

    const manifest = `
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
      - name: auth-server
        env:
        - name: DATABASE_URL
          valueFrom:
            secretKeyRef:
              name: auth-secrets
              key: db-url
`;

    const investigation = await CodebaseInvestigatorAgent.run({
      workspaceFiles: { 'k8s/auth/deployment.yaml': manifest },
      liveClusterState: { podName, namespace, secretKeys: { 'auth-secrets': ['DATABASE_URL'] } },
    });
    expect(investigation.driftDetected).toBe(true);
    expect(investigation.findings[0].issue).toContain('db-url');

    const corrected = manifest.replace('key: db-url', 'key: DATABASE_URL');
    const diff = createTwoFilesPatch('deployment.yaml', 'deployment.yaml', manifest, corrected);
    const command = ['kubectl', 'patch', 'deployment/auth-api-v2', '-n', namespace, '--patch', corrected] as const;

    const confirmationRequest: ConfirmationRequest = {
      id: 'conf-auth-001',
      toolName: 'k8s_apply_patch',
      args: { command: command.join(' '), diff },
      riskLevel: 'medium',
      prompt: 'Apply secretKeyRef patch to auth-api-v2 deployment in namespace auth?',
      diff,
    };
    expect(confirmationRequest.diff).toContain('key: DATABASE_URL');

    const userDecision = await approveRemediation(confirmationRequest);
    expect(userDecision).toBe('ALLOW');

    const auditTrail = new RemediationAuditTrail();
    const execFileFn = vi.fn().mockResolvedValue({ stdout: 'deployment.apps/auth-api-v2 configured', stderr: '' });
    const result = await executeRemediationCommand(command, { auditTrail, execFileFn });

    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('deployment.apps/auth-api-v2 configured');
    expect(execFileFn).toHaveBeenCalledWith('kubectl', command.slice(1), expect.any(Object));
    expect(auditTrail.getRecords()).toHaveLength(1);
    expect(auditTrail.getRecords()[0].success).toBe(true);
  });
});
