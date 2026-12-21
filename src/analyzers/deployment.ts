import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listDeployments } from '../kubernetes/resources';

/**
 * Resolves the name of the Deployment, defaulting to 'unknown-deployment' if missing.
 * @param deployment The Deployment object.
 */
const deploymentName = (deployment: k8s.V1Deployment) => deployment.metadata?.name ?? 'unknown-deployment';

/**
 * Resolves the namespace of the Deployment, defaulting to 'default' if missing.
 * @param deployment The Deployment object.
 */
const deploymentNamespace = (deployment: k8s.V1Deployment) => deployment.metadata?.namespace ?? 'default';

/**
 * Checks deployment replica status, comparing desired, available, and unavailable counts.
 * @param deployment The Deployment object.
 * @returns Array of failures found.
 */
const checkDeploymentReplicas = (deployment: k8s.V1Deployment): Failure[] => {
  const failures: Failure[] = [];
  const desired = deployment.spec?.replicas ?? 1;
  const available = deployment.status?.availableReplicas ?? 0;
  const unavailable = deployment.status?.unavailableReplicas ?? 0;

  const conditions=deployment.status?.conditions ?? [];
  if (['Progressing','Available'].every(type=>conditions.some(x=>x.type===type && x.status==='True'))) return [];
  if (desired > available) {
    failures.push({
      text: `Deployment has ${available}/${desired} available replica${desired === 1 ? '' : 's'}`,
    });
  } else if (unavailable > 0) {
    failures.push({ text: `Deployment has ${unavailable} unavailable replica${unavailable === 1 ? '' : 's'}` });
  }
  return failures;
};

/**
 * Checks deployment status conditions, focusing on rollout deadlines and failed status flags.
 * @param deployment The Deployment object.
 * @returns Array of failures found.
 */
const checkDeploymentConditions = (deployment: k8s.V1Deployment): Failure[] => {
  const failures: Failure[] = [];
  for (const condition of deployment.status?.conditions ?? []) {
    if (condition.type === 'Progressing' && condition.status === 'False' && condition.reason === 'ProgressDeadlineExceeded') {
      failures.push({
        text: `Deployment rollout exceeded progress deadline${condition.message ? `: ${condition.message}` : ''}`,
      });
    } else if (condition.type === 'Progressing' && condition.status === 'False') {
      const detail = [condition.reason, condition.message].filter(Boolean).join(' - ');
      failures.push({
        code: 'rollout-stalled',
        text: 'Deployment rollout is not progressing' + (detail ? ': ' + detail : ''),
      });
    } else if (condition.type === 'ReplicaFailure' && condition.status === 'True') {
      failures.push({text:'ReplicaFailure '+(condition.message ?? condition.reason ?? '')});
    } else if (condition.type!=='ReplicaFailure' && condition.status === 'False' && condition.message) {
      failures.push({ text: `Deployment condition ${condition.type} is False: ${condition.message}` });
    }
  }
  return failures;
};

/**
 * Evaluates the Deployment specs and status, checks for replica availability and rollout progress delays.
 * @param deployment The Deployment object.
 * @returns Array of failures found.
 */
const getDeploymentFailures = (deployment: k8s.V1Deployment): Failure[] => [
  ...checkDeploymentReplicas(deployment),
  ...checkDeploymentConditions(deployment),
];

/**
 * Analyzer implementation focused on Kubernetes Deployments.
 */
export const DeploymentAnalyzer: Analyzer = {
  name: 'Deployment',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const deployments = await listDeployments(context);
    return deployments.flatMap((deployment) => {
      if (deployment.spec?.paused || (deployment.metadata?.generation ?? 0) > (deployment.status?.observedGeneration ?? 0)) return [];
      const errors = getDeploymentFailures(deployment);
      if (!errors.length) return [];
      return [{
        kind: 'Deployment',
        name: deploymentName(deployment),
        namespace: deploymentNamespace(deployment),
        errors,
      }];
    });
  },
};
