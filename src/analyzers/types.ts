import type { KubernetesResourceOptions } from '../kubernetes/resources';

export interface Analyzer {
  descriptor?: import('./descriptors').AnalyzerDescriptor;
  name: string;
  analyze(context: AnalyzerContext): Promise<AnalyzerResult[]>;
}

export interface AnalyzerContext extends KubernetesResourceOptions {
  references?: WeakMap<Failure,string[]>;
  withDocs?: boolean;
  onParents?: (objects: import('@kubernetes/client-node').KubernetesObject[]) => void;
  eventSources?: WeakMap<AnalyzerResult, import('@kubernetes/client-node').CoreV1Event>;
  containers?: WeakMap<object, string>;
}

export interface AnalyzerResult {
  kind: string;
  name: string;
  namespace?: string;
  parentObject?: string;
  relatedFindingIds?: string[];
  errors: Failure[];
  details?: string;
  consensus?: import('../agent/types').ConsensusDiagnosis;
  fallbackBadge?: string;
  fallbackReason?: string;
  fallbackStep?: 'council' | 'rule_engine' | 'legacy_ai' | 'raw_summary';
  ruleMatch?: any;
}

export interface Failure {
  findingId?: string;
  evidenceIds?: string[];
  fingerprint?: string;
  code?: string;
  severity?: 'info' | 'warning' | 'error' | 'critical';
  container?: string;
  previous?: boolean;
  text: string;
  kubernetesDoc?: string;
  sensitive?: SensitiveValue[];
}

export interface SensitiveValue {
  unmasked: string;
  masked: string;
}
