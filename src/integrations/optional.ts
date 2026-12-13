import { scaledObject } from './keda/scaledobject';
import { scaledJob } from './keda/scaledjob';
import { policyReport, clusterPolicyReport } from './kyverno/policy-report';
import { prometheusConfig } from './prometheus/config';

export const optionalIntegrations = [scaledObject, scaledJob, policyReport, clusterPolicyReport, prometheusConfig];
