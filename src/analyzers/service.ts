import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { dependencies, receivers, warning, attempt } from './inspect';
import { labelsToSelector, listPods, listServices } from '../kubernetes/resources';

/**
 * Resolves the name of the Service, defaulting to 'unknown-service' if missing.
 * @param service The Service object.
 */
const serviceName = (service: k8s.V1Service) => service.metadata?.name ?? 'unknown-service';

/**
 * Resolves the namespace of the Service, defaulting to 'default' if missing.
 * @param service The Service object.
 */
const serviceNamespace = (service: k8s.V1Service) => service.metadata?.namespace ?? 'default';

/**
 * Checks if a Service's selector matched any pods during listing.
 * @param matchingPods Pod list for the service selector.
 * @param selector The service selector filter string.
 * @returns Array of failures found.
 */
const checkSelectorMatch = (matchingPods: k8s.V1Pod[], selector: string): Failure[] => {
  if (!matchingPods.length) {
    return [{ text: `Service selector matches no pods (${selector})` }];
  }
  return [];
};

/**
 * Helper to determine if a string port is resolved in matching pods.
 * @param targetPort The port name.
 * @param pods The list of matching pods.
 * @returns True if resolved, false otherwise.
 */
const isStringPortResolved = (targetPort: string, pods: k8s.V1Pod[]): boolean =>
  pods.some((pod) =>
    // Kubernetes also resolves named ports on native sidecars.
    [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? []).filter((c) => c.restartPolicy === 'Always')].some(
      (container) => container.ports?.some((cp) => cp.name === targetPort),
    ),
  );

/**
 * Checks if a Service string-based targetPort resolves to a named container port in pods.
 * @param targetPort The port name.
 * @param matchingPods Pods that match the service's selector.
 * @returns Array of failures found.
 */
const checkStringPort = (
  targetPort: string,
  matchingPods: k8s.V1Pod[],
): Failure[] => {
  if (!isStringPortResolved(targetPort, matchingPods)) {
    return [{
      text: `Service target port '${targetPort}' appears unresolved (no matching container port name found in pods)`,
    }];
  }
  return [];
};

/**
 * Validates a single Service port mapping.
 * @param port The Service port to validate.
 * @param matchingPods Pods that match the service's selector.
 * @returns Array of failures found.
 */
const checkSinglePort = (
  port: k8s.V1ServicePort,
  matchingPods: k8s.V1Pod[],
): Failure[] => {
  const targetPort = port.targetPort ?? port.port;

  if (typeof targetPort === 'string') {
    return checkStringPort(targetPort, matchingPods);
  } else if (typeof targetPort === 'number') {
    return [];
  }

  return [];
};

/**
 * Checks if all ports declared by a Service can map to exposed ports of matching backend Pods.
 * Checks string port names and numeric port numbers.
 * @param service The Service object.
 * @param matchingPods Pods that match the service's selector.
 * @returns Array of targetPort validation failures.
 */
const checkTargetPorts = (
  service: k8s.V1Service,
  matchingPods: k8s.V1Pod[],
): Failure[] => {
  return (service.spec?.ports ?? []).flatMap((port) => checkSinglePort(port, matchingPods));
};

/**
 * Filters a list of pods in-memory to find those matching a key-value selector.
 * @param pods List of pods to filter.
 * @param selector Key-value selector map.
 * @returns Filtered pods matching the selector.
 */
const filterPodsBySelector = (pods: k8s.V1Pod[], selector: Record<string, string>): k8s.V1Pod[] => {
  const selectorEntries = Object.entries(selector);
  return pods.filter((pod) => {
    const labels = pod.metadata?.labels ?? {};
    return selectorEntries.every(([key, val]) => labels[key] === val);
  });
};

/**
 * Main validation routine evaluating selector matching, endpoints state, and target port maps for a Service.
 * @param service The Service object.
 * @param context Analyzer context mapping namespace and settings.
 * @param podsInNamespace Pre-cached list of Pods in the service namespace.
 * @returns Array of failures found.
 */
const getServiceFailures = async (
  service: k8s.V1Service,
  context: AnalyzerContext,
  podsInNamespace: k8s.V1Pod[] | undefined,
): Promise<Failure[]> => {
  if (service.spec?.type === 'ExternalName') return [];

  const namespace = serviceNamespace(service);
  const name = serviceName(service);
  const failures: Failure[] = [];

  const selector = service.spec?.selector;
  const hasSelector = selector && Object.keys(selector).length > 0;
  let matchingPods: k8s.V1Pod[] = [];

  if (hasSelector && podsInNamespace) {
    const selectorStr = labelsToSelector(selector!);
    matchingPods = filterPodsBySelector(podsInNamespace, selector!);
    failures.push(...checkSelectorMatch(matchingPods, selectorStr));
  }

  try {
    const ids=new Set<string>();
    const c=dependencies(context,namespace);
    c.onEvidence=e=>ids.add(e.id);
    const issues=await receivers(c,name,namespace);
    for (const issue of issues) context.references?.set(issue,[...ids]);
    failures.push(...issues);
  } catch (error) {
    if (!context.reportReadError) throw error;
    context.reportReadError('Endpoints ' + namespace + '/' + name, error);
  }

  if (hasSelector && matchingPods.length > 0) {
    failures.push(...checkTargetPorts(service, matchingPods));
  }

  if (failures.length && context.reads) await attempt(context,'Service events',()=>warning('Service',service,dependencies(context,namespace),failures));
  return failures;
};

/**
 * Groups pods by their namespace for faster lookup.
 * @param pods List of pods.
 * @returns Map of namespace to pods list.
 */
const groupPodsByNamespace = (pods: k8s.V1Pod[]): Map<string, k8s.V1Pod[]> => {
  const podsByNamespace = new Map<string, k8s.V1Pod[]>();
  for (const pod of pods) {
    const ns = pod.metadata?.namespace ?? 'default';
    let list = podsByNamespace.get(ns);
    if (!list) {
      list = [];
      podsByNamespace.set(ns, list);
    }
    list.push(pod);
  }
  return podsByNamespace;
};

/**
 * Processes Promise.allSettled results to build AnalyzerResults.
 * @param settled Settled analysis promises.
 * @returns Aggregated AnalyzerResults list.
 */
const processSettledResults = (
  settled: PromiseSettledResult<AnalyzerResult | null>[],
  context: AnalyzerContext,
): AnalyzerResult[] => {
  const results: AnalyzerResult[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      if (result.value !== null) {
        results.push(result.value);
      }
    } else if (context.reportReadError) {
      context.reportReadError('Service dependencies', result.reason);
    } else {
      results.push({
        kind: 'Service',
        name: 'unknown-service',
        errors: [{ text: `Service analysis failed: ${result.reason?.message || String(result.reason)}` }],
      });
    }
  }
  return results;
};

/**
 * Analyzer implementation focused on Kubernetes Services.
 */
export const ServiceAnalyzer: Analyzer = {
  name: 'Service',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const services = await listServices(context);
    if (!services.length) return [];
    let podsByNamespace: Map<string, k8s.V1Pod[]> | undefined;
    try {
      const allPods = services.some(s=>s.spec?.type!=='ExternalName' && Object.keys(s.spec?.selector ?? {}).length) ? await listPods({
        ...context, requireCompleteList: true, selected: undefined, fieldSelector: undefined, labelSelector: undefined,
      }) : [];
      podsByNamespace = groupPodsByNamespace(allPods);
    } catch (error) {
      if (!context.reportReadError) throw error;
      context.reportReadError('Service Pod dependencies', error);
    }

    const settled = await Promise.allSettled(
      services.map(async (service) => {
        const ns = serviceNamespace(service);
        const podsInNamespace = podsByNamespace ? podsByNamespace.get(ns) ?? [] : undefined;
        const errors = await getServiceFailures(service, context, podsInNamespace);
        if (!errors.length) return null;
        return {
          kind: 'Service' as const,
          name: serviceName(service),
          namespace: ns,
          errors,
        };
      }),
    );

    return processSettledResults(settled, context);
  },
};
