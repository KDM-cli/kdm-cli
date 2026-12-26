import { grouped } from '../kubernetes/related';
import { attempt,dependencies } from './inspect';
import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listPods } from '../kubernetes/resources';

/**
 * Checks if a container runs as root (runAsNonRoot is not set).
 * @param container The container spec.
 * @param podSecCtx The pod-level security context.
 * @returns Array of failures found.
 */
const checkRunAsRoot = (
  container: k8s.V1Container,
  podSecCtx: k8s.V1PodSecurityContext | undefined,
): Failure[] => {
  const containerCtx = container.securityContext;
  const runAsNonRoot = containerCtx?.runAsNonRoot ?? podSecCtx?.runAsNonRoot;
  if (runAsNonRoot !== true) {
    return [{ text: `Container ${container.name} may run as root (runAsNonRoot not set)` }];
  }
  return [];
};

/**
 * Checks if a container runs in privileged mode.
 * @param container The container spec.
 * @returns Array of failures found.
 */
const checkPrivileged = (container: k8s.V1Container): Failure[] => {
  if (container.securityContext?.privileged) {
    return [{ text: `Container ${container.name} is running in privileged mode` }];
  }
  return [];
};

/**
 * Checks if a container has a read-only root filesystem.
 * @param container The container spec.
 * @returns Array of failures found.
 */
const checkReadOnlyRootFS = (container: k8s.V1Container): Failure[] => {
  if (!container.securityContext?.readOnlyRootFilesystem) {
    return [{ text: `Container ${container.name} does not have a read-only root filesystem` }];
  }
  return [];
};

/**
 * Analyzer implementation focused on Pod security best practices.
 * Checks containers for root user, privileged mode, and read-only filesystem.
 */
export const SecurityAnalyzer: Analyzer = {
  name: 'Security',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const pods = await listPods(context);
    const results:AnalyzerResult[]=pods.flatMap((pod) => {
      const podSecCtx = pod.spec?.securityContext;
      const allErrors: Failure[] = [];
      const allContainers = [
        ...(pod.spec?.containers ?? []),
        ...(pod.spec?.initContainers ?? []),
      ];
      for (const container of allContainers) {
        allErrors.push(
          ...checkRunAsRoot(container, podSecCtx),
          ...checkPrivileged(container),
          ...checkReadOnlyRootFS(container),
        );
      }
      if (pod.spec?.serviceAccountName==='default') allErrors.push({severity:'info',code:'default-account',text:'Pod uses the default ServiceAccount'});
      if (!allErrors.length) return [];
      return [{
        kind: 'Pod',
        name: pod.metadata?.name ?? 'unknown-pod',
        namespace: pod.metadata?.namespace ?? 'default',
        errors: allErrors,
      }];
    });
    if (context.reads && !context.selected && !context.labelSelector) {
      const c=dependencies(context,context.namespace);
      const bindings=await attempt(c,'RoleBindings',()=>grouped(c,'RoleBinding','rolebindings'));
      for (const binding of bindings ?? []) await attempt(c,'Role reference',async()=>{
        const {name,kind}=binding.roleRef;
        if (!['Role','ClusterRole'].includes(kind)) throw new Error('Unknown role kind');
        const ids:string[]=[];
        const roles=await grouped({...c,namespace:binding.metadata.namespace,fieldSelector:'metadata.name='+name,
          onEvidence:e=>ids.push(e.id)},kind,kind.toLowerCase()+'s');
        if (!roles.some(r=>r.metadata.name===name)) {
          const failure={code:'role-reference',text:'Missing '+kind+' '+name};
          context.references?.set(failure,ids);
          results.push({kind:'RoleBinding',name:binding.metadata.name,namespace:binding.metadata.namespace,errors:[failure]});
        }
      });
    }
    return results;
  },
};
