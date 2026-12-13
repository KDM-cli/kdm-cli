import type { V1Ingress, V1PodDisruptionBudget } from '@kubernetes/client-node';
import type { AnalyzerContext, Failure } from './types';
import { attempt, matches } from './inspect';
import { exists, grouped } from '../kubernetes/related';
import { listServices, listGateways, listGatewayClasses, listPods } from '../kubernetes/resources';

const named = (c: AnalyzerContext, name: string) => ({ ...c, fieldSelector: 'metadata.name=' + name });

async function service(
  c: AnalyzerContext,
  name: string,
  port: string | number | undefined,
  errors: Failure[],
) {
  const svc = (await listServices(named(c, name))).find((s) => s.metadata?.name === name);
  if (!svc) errors.push({ text: 'Missing backend Service ' + c.namespace + '/' + name });
  else if (port !== undefined && !svc.spec?.ports?.some((p) => p.name === port || p.port === port)) {
    errors.push({ text: 'Missing Service port ' + name + '/' + port });
  }
}

export async function ingressRefs(item: V1Ingress, c: AnalyzerContext, errors: Failure[]) {
  if (!c.reads) return;
  const spec = item.spec;
  const legacy = item.metadata?.annotations?.['kubernetes.io/ingress.class'];
  const cls = spec?.ingressClassName ?? legacy;
  if (cls && !(!spec?.ingressClassName && ['gce', 'gce-internal'].includes(cls)))
    await attempt(c, 'IngressClass', async () => {
      if (
        !(await grouped(named(c, cls), 'IngressClass', 'ingressclasses')).some((x) => x.metadata.name === cls)
      )
        errors.push({ text: 'Missing IngressClass ' + cls });
    });
  for (const tls of spec?.tls ?? [])
    if (tls.secretName)
      await attempt(c, 'TLS', async () => {
        if (!(await exists(c, 'Secret', tls.secretName!)))
          errors.push({ text: 'Missing TLS Secret ' + tls.secretName });
      });
  const backends = [
    spec?.defaultBackend,
    ...(spec?.rules ?? []).flatMap((r) => r.http?.paths.map((p) => p.backend) ?? []),
  ];
  for (const backend of backends) {
    const ref = backend?.service;
    if (ref?.name)
      await attempt(c, 'Ingress backend', () =>
        service(c, ref.name, ref.port?.number ?? ref.port?.name, errors),
      );
  }
}

function current(obj: any, conditions: any[], type: string, errors: Failure[]) {
  if (
    !conditions?.some(
      (x) =>
        x.type === type && (!obj.metadata?.generation || x.observedGeneration === obj.metadata.generation),
    )
  ) {
    errors.push({ code: 'condition', severity: 'info', text: 'Missing or stale ' + type + ' condition' });
  }
}
export async function classStatus(item: any, _c: AnalyzerContext, errors: Failure[]) {
  current(item, item.status?.conditions, 'Accepted', errors);
}
export async function gatewayRefs(item: any, c: AnalyzerContext, errors: Failure[]) {
  await classStatus(item, c, errors);
  current(item, item.status?.conditions, 'Programmed', errors);
  const name = item.spec?.gatewayClassName;
  if (name && !(await listGatewayClasses(named(c, name))).some((x) => x.metadata.name === name))
    errors.push({ text: 'Missing GatewayClass ' + name });
}

async function parent(route: any, ref: any, c: AnalyzerContext, errors: Failure[]) {
  if (
    (ref.kind ?? 'Gateway') !== 'Gateway' ||
    (ref.group ?? 'gateway.networking.k8s.io') !== 'gateway.networking.k8s.io'
  )
    return;
  const namespace = ref.namespace ?? c.namespace;
  const gw = (await listGateways(named({ ...c, namespace }, ref.name))).find(
    (x) => x.metadata.name === ref.name,
  );
  if (!gw) return void errors.push({ text: 'Missing parent Gateway ' + namespace + '/' + ref.name });
  for (const listener of gw.spec?.listeners ?? []) {
    if ((ref.sectionName && listener.name !== ref.sectionName) || (ref.port && listener.port !== ref.port))
      continue;
    if (!['HTTP', 'HTTPS'].includes(listener.protocol)) continue;
    if (
      listener.allowedRoutes?.kinds?.length &&
      !listener.allowedRoutes.kinds.some((k: any) => k.kind === 'HTTPRoute')
    )
      continue;
    const ns = listener.allowedRoutes?.namespaces;
    if (ns?.from === 'All' || ((ns?.from ?? 'Same') === 'Same' && namespace === c.namespace)) return;
    if (ns?.from === 'Selector') {
      const source = await exists(c, 'Namespace', c.namespace!);
      if (!source || matches(ns.selector, source.metadata.labels)) return;
    }
  }
  errors.push({ text: 'No matching Gateway listener permits this route on ' + ref.name });
}

export async function routeRefs(route: any, c: AnalyzerContext, errors: Failure[]) {
  for (const status of route.status?.parents ?? []) current(route, status.conditions, 'Accepted', errors);
  for (const ref of route.spec?.parentRefs ?? []) {
    if (
      !route.status?.parents?.some(
        (p: any) =>
          p.parentRef?.name === ref.name &&
          (p.parentRef.namespace ?? c.namespace) === (ref.namespace ?? c.namespace),
      )
    ) {
      errors.push({ severity: 'info', text: 'No parent status for ' + ref.name });
    }
    await attempt(c, 'Gateway parent', () => parent(route, ref, c, errors));
  }
  for (const rule of route.spec?.rules ?? [])
    for (const ref of rule.backendRefs ?? []) {
      if (ref.group || (ref.kind && ref.kind !== 'Service')) continue;
      const namespace = ref.namespace ?? c.namespace;
      const target = { ...c, namespace };
      if (namespace !== c.namespace)
        await attempt(c, 'ReferenceGrant', async () => {
          const grants = await grouped(target, 'ReferenceGrant', 'referencegrants');
          const allowed = grants.some(
            (g) =>
              g.spec?.from?.some(
                (f: any) =>
                  f.namespace === c.namespace &&
                  f.kind === 'HTTPRoute' &&
                  f.group === 'gateway.networking.k8s.io',
              ) &&
              g.spec?.to?.some(
                (t: any) => !t.group && t.kind === 'Service' && (!t.name || t.name === ref.name),
              ),
          );
          if (!allowed)
            errors.push({ text: 'No ReferenceGrant permits Service ' + namespace + '/' + ref.name });
        });
      if (c.reads && !ref.port) errors.push({ text: 'Missing backend Service port for ' + ref.name });
      if (c.reads) await attempt(c, 'Route backend', () => service(target, ref.name, ref.port, errors));
    }
}

export async function budgetSelector(item: V1PodDisruptionBudget, c: AnalyzerContext, errors: Failure[]) {
  const selector = item.spec?.selector;
  if (!selector || !c.reads || !item.status?.expectedPods) return;
  if (!(await listPods(c)).some((p) => matches(selector, p.metadata?.labels))) {
    errors.push({
      severity: 'info',
      text: 'No current Pods match the selector despite nonzero expectedPods',
    });
  }
}
