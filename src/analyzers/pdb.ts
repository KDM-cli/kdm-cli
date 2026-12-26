import { inspect, warning } from './inspect';
import { budgetSelector } from './network-checks';
import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listPDBs } from '../kubernetes/resources';

/**
 * Checks PDB disruption budget status for blocked evictions.
 * @param pdb The PDB object.
 * @returns Array of failures found.
 */
const checkPDBDisruptions = (pdb: k8s.V1PodDisruptionBudget): Failure[] => {
  const failures: Failure[] = [];
  const allowed = pdb.status?.disruptionsAllowed ?? 0;
  const current = pdb.status?.currentHealthy ?? 0;
  const expected = pdb.status?.desiredHealthy ?? 0;

  if (allowed === 0 && current < expected) {
    failures.push({ text: 'PDB allows zero disruptions — evictions are blocked' });
  }
  const pods = pdb.status?.expectedPods ?? 0;
  if (allowed === 0 && current >= expected && pods > 0) {
    // Healthy Pods, but no voluntary eviction can succeed. When the budget needs
    // every Pod this never clears by itself and blocks node drains.
    failures.push({
      code: 'evictions-blocked',
      severity: expected >= pods ? 'warning' : 'info',
      text: `PDB allows zero disruptions with ${current}/${pods} pods healthy and ${expected} required — evictions and node drains are blocked`,
    });
  }
  if (current < expected) {
    failures.push({ text: `PDB has ${current}/${expected} healthy pods` });
  }
  return failures;
};

/**
 * Checks PDB status conditions for issues.
 * @param pdb The PDB object.
 * @returns Array of failures found.
 */
const checkPDBConditions = (pdb: k8s.V1PodDisruptionBudget): Failure[] => {
  const failures: Failure[] = [];
  for (const cond of pdb.status?.conditions ?? []) {
    if (cond.type==='DisruptionAllowed' && cond.status === 'False' && cond.reason==='SyncFailed' && cond.message) {
      failures.push({ text: `PDB condition ${cond.type} is False: ${cond.message}` });
    }
  }
  return failures;
};

/**
 * Analyzer implementation focused on Kubernetes PodDisruptionBudgets.
 */
export const PDBAnalyzer: Analyzer = {
  name: 'PodDisruptionBudget',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const resources = await listPDBs(context);
    return inspect(context,'PodDisruptionBudget',resources,(pdb)=>[...checkPDBDisruptions(pdb), ...checkPDBConditions(pdb)],budgetSelector);
  },
};
