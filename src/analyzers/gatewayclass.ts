import { inspect, warning } from './inspect';
import { classStatus } from './network-checks';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listGatewayClasses } from '../kubernetes/resources';

/**
 * Checks GatewayClass for accepted condition status.
 * @param gc The GatewayClass custom resource.
 * @returns Array of failures found.
 */
const checkGatewayClassConditions = (gc: any): Failure[] => {
  const failures: Failure[] = [];
  for (const cond of gc.status?.conditions ?? []) {
    if (gc.metadata?.generation && cond.observedGeneration !== gc.metadata.generation) continue;
    if (cond.type === 'Accepted' && cond.status !== 'True') {
      failures.push({
        text: `GatewayClass not accepted${cond.reason ? `: ${cond.reason}` : ''}${cond.message ? ` - ${cond.message}` : ''}`,
      });
    }
  }
  return failures;
};

/**
 * Analyzer implementation focused on Kubernetes Gateway API GatewayClasses.
 */
export const GatewayClassAnalyzer: Analyzer = {
  name: 'GatewayClass',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const resources = await listGatewayClasses(context);
    return inspect(context,'GatewayClass',resources,(gc: any)=>checkGatewayClassConditions(gc),classStatus);
  },
};
