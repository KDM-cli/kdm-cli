import { optionalIntegrations } from '../integrations/optional';
import { MutatingWebhookConfigurationAnalyzer } from './mutating-webhook';
import { ValidatingWebhookConfigurationAnalyzer } from './validating-webhook';
import { Analyzer } from './types';
import { PodAnalyzer } from './pod';
import { DeploymentAnalyzer } from './deployment';
import { ServiceAnalyzer } from './service';
import { PersistentVolumeClaimAnalyzer } from './pvc';
import { NodeAnalyzer } from './node';
import { ReplicaSetAnalyzer } from './replicaset';
import { StatefulSetAnalyzer } from './statefulset';
import { DaemonSetAnalyzer } from './daemonset';
import { JobAnalyzer } from './job';
import { CronJobAnalyzer } from './cronjob';
import { IngressAnalyzer } from './ingress';
import { ConfigMapAnalyzer } from './configmap';
import { HPAAnalyzer } from './hpa';
import { PDBAnalyzer } from './pdb';
import { NetworkPolicyAnalyzer } from './networkpolicy';
import { EventsAnalyzer } from './events';
import { LogAnalyzer } from './log-analyzer';
import { SecurityAnalyzer } from './security';
import { StorageAnalyzer } from './storage';
import { GatewayClassAnalyzer } from './gatewayclass';
import { GatewayAnalyzer } from './gateway';
import { HTTPRouteAnalyzer } from './httproute';
import { analyzerProfiles, type AnalyzerProfile, builtInDescriptors, type AnalyzerDescriptor } from './descriptors';

import { admissionPolicy, admissionBinding } from './validating-admission-policy';
import { resourceClaim } from './resourceclaim';
import { nodeClaim } from './nodeclaim';
import { nodePool } from './nodepool';
import { clusterCatalog } from './clustercatalog';
import { clusterExtension } from './clusterextension';
import { clusterServiceVersion } from './clusterserviceversion';
import { subscription } from './subscription';
import { installPlan } from './installplan';
import { catalogSource } from './catalogsource';
import { operatorGroup } from './operatorgroup';

class AnalyzerRegistry {
  defaults(): string[] { return this.profile('default'); }

  profile(name: AnalyzerProfile): string[] {
    if (!analyzerProfiles.includes(name)) throw new Error('Unknown analyzer profile: ' + name);
    if (name === 'optional-crds' || name === 'integrations') return [...this.builtInAnalyzers.values()]
      .filter(a => a.descriptor?.profiles.includes(name)).map(a => a.name);
    return builtInDescriptors.filter(d => d.profiles.includes(name)).map(d => d.name);
  }

  describe(name: string): AnalyzerDescriptor {
    return builtInDescriptors.find(d => d.name === name) ?? this.trusted(name)?.descriptor ?? this.get(name)?.descriptor
      ?? { name, aliases: [], profiles: [], dependencies: [] };
  }

  requirement(kind: string): import('./descriptors').ResourceRequirement {
    if (kind === 'Namespace') return { kind, apiVersion: 'v1', scope: 'cluster' };
    for (const analyzer of this.list()) {
      const descriptor = this.describe(analyzer.name);
      const match = [descriptor.subject, ...descriptor.dependencies].find(r => r?.kind === kind && !r.subresource);
      if (match) return match;
    }
    throw new Error('Unsupported resource ' + kind);
  }

  isClusterKind(kind: string): boolean {
    return this.list().some(analyzer => {
      const descriptor = this.describe(analyzer.name);
      return [descriptor.subject, ...descriptor.dependencies].some(r => r?.kind === kind && r.scope === 'cluster');
    });
  }

  canonical(input: string): string {
    const name = input.trim();
    if (this.has(name)) return name;
    const lower = name.toLowerCase();
    const builtIn = builtInDescriptors.find(d => d.aliases.includes(lower));
    return builtIn?.name ?? this.list().find(a =>
      [a.name.toLowerCase(), a.name.toLowerCase() + 's'].includes(lower)
      || a.descriptor?.aliases.includes(lower))?.name ?? name;
  }

  private analyzers = new Map<string, Analyzer>();
  private builtInAnalyzers = new Map<string, Analyzer>();

  trusted(name: string) { return this.builtInAnalyzers.get(name); }

  register(analyzer: Analyzer): void {
    this.analyzers.set(analyzer.name, analyzer);
  }

  registerBuiltIn(analyzer: Analyzer): void {
    this.register(analyzer);
    this.builtInAnalyzers.set(analyzer.name, analyzer);
  }

  isBuiltIn(name: string): boolean {
    return this.builtInAnalyzers.has(name);
  }

  get(name: string): Analyzer | undefined {
    return this.analyzers.get(name);
  }

  list(): Analyzer[] {
    return Array.from(this.analyzers.values());
  }

  has(name: string): boolean {
    return this.analyzers.has(name);
  }

  unregister(name: string): boolean {
    if (this.isBuiltIn(name)) return false;
    return this.analyzers.delete(name);
  }

  clear(): void {
    this.analyzers.clear();
  }
}

export const registry = new AnalyzerRegistry();

// Register core analyzers (Phase 2)
registry.registerBuiltIn(PodAnalyzer);
registry.registerBuiltIn(DeploymentAnalyzer);
registry.registerBuiltIn(ServiceAnalyzer);
registry.registerBuiltIn(PersistentVolumeClaimAnalyzer);
registry.registerBuiltIn(NodeAnalyzer);

// Register expanded analyzers (Phase 8)
registry.registerBuiltIn(ReplicaSetAnalyzer);
registry.registerBuiltIn(StatefulSetAnalyzer);
registry.registerBuiltIn(DaemonSetAnalyzer);
registry.registerBuiltIn(JobAnalyzer);
registry.registerBuiltIn(CronJobAnalyzer);
registry.registerBuiltIn(IngressAnalyzer);
registry.registerBuiltIn(ConfigMapAnalyzer);
registry.registerBuiltIn(HPAAnalyzer);
registry.registerBuiltIn(PDBAnalyzer);
registry.registerBuiltIn(NetworkPolicyAnalyzer);
registry.registerBuiltIn(EventsAnalyzer);
registry.registerBuiltIn(LogAnalyzer);
registry.registerBuiltIn(SecurityAnalyzer);
registry.registerBuiltIn(StorageAnalyzer);
registry.registerBuiltIn(GatewayClassAnalyzer);
registry.registerBuiltIn(GatewayAnalyzer);
registry.registerBuiltIn(HTTPRouteAnalyzer);

registry.registerBuiltIn(ValidatingWebhookConfigurationAnalyzer);

registry.registerBuiltIn(MutatingWebhookConfigurationAnalyzer);

for (const analyzer of [admissionPolicy, admissionBinding, resourceClaim, nodeClaim, nodePool, clusterCatalog, clusterExtension, clusterServiceVersion, subscription, installPlan, catalogSource, operatorGroup, ...optionalIntegrations]) registry.registerBuiltIn(analyzer);

export {
  PodAnalyzer,
  DeploymentAnalyzer,
  ServiceAnalyzer,
  PersistentVolumeClaimAnalyzer,
  NodeAnalyzer,
  ReplicaSetAnalyzer,
  StatefulSetAnalyzer,
  DaemonSetAnalyzer,
  JobAnalyzer,
  CronJobAnalyzer,
  IngressAnalyzer,
  ConfigMapAnalyzer,
  HPAAnalyzer,
  PDBAnalyzer,
  NetworkPolicyAnalyzer,
  EventsAnalyzer,
  LogAnalyzer,
  SecurityAnalyzer,
  StorageAnalyzer,
  GatewayClassAnalyzer,
  GatewayAnalyzer,
  HTTPRouteAnalyzer,
  MutatingWebhookConfigurationAnalyzer,
  ValidatingWebhookConfigurationAnalyzer,
};
