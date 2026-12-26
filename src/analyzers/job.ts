import { inspect, warning } from './inspect';
import type * as k8s from '@kubernetes/client-node';
import type { Analyzer, AnalyzerContext, AnalyzerResult, Failure } from './types';
import { listJobs } from '../kubernetes/resources';

/**
 * Checks Job completion and failure status.
 * @param job The Job object.
 * @returns Array of failures found.
 */
const checkJobStatus = (job: k8s.V1Job): Failure[] => {
  const failures: Failure[] = [];
  const failed = job.status?.failed ?? 0;
  if (failed > 0) {
    failures.push({ text: `Job has ${failed} failed pod${failed === 1 ? '' : 's'}` });
  }
  return failures;
};

/**
 * Checks Job status conditions for failure reasons.
 * @param job The Job object.
 * @returns Array of failures found.
 */
const checkJobConditions = (job: k8s.V1Job): Failure[] => {
  const failures: Failure[] = [];
  for (const cond of job.status?.conditions ?? []) {
    if (cond.type === 'Failed' && cond.status === 'True') {
      failures.push({
        text: `Job failed${cond.reason ? `: ${cond.reason}` : ''}${cond.message ? ` - ${cond.message}` : ''}`,
      });
    }
  }
  return failures;
};

/**
 * Checks if Job has exceeded its backoff limit.
 * @param job The Job object.
 * @returns Array of failures found.
 */
const checkJobBackoffLimit = (job: k8s.V1Job): Failure[] => {
  const backoffLimit = job.spec?.backoffLimit ?? 6;
  const failed = job.status?.failed ?? 0;
  if (
    failed > backoffLimit ||
    job.status?.conditions?.some((x) => x.status === 'True' && x.reason === 'BackoffLimitExceeded')
  ) {
    return [{ text: `Job exceeded backoff limit (${failed}/${backoffLimit})` }];
  }
  return [];
};

/** True when the Job reached its goal, whatever happened to earlier attempts. */
export function jobSucceeded(job: k8s.V1Job): boolean {
  const conditions = job.status?.conditions ?? [];
  return conditions.some(condition =>
    condition.status === 'True' && ['Complete', 'SuccessCriteriaMet'].includes(condition.type)
  ) || (
    (job.status?.succeeded ?? 0) >= (job.spec?.completions ?? 1) &&
    !job.status?.active &&
    !conditions.some(condition => condition.type === 'Failed' && condition.status === 'True')
  );
}

function jobFailures(job: k8s.V1Job): Failure[] {
  if (jobSucceeded(job)) return [];

  const failures = [...checkJobStatus(job), ...checkJobConditions(job), ...checkJobBackoffLimit(job)];
  if (job.spec?.suspend) {
    failures.push({
      code: 'suspended', severity: 'info',
      text: 'Job is suspended. Kubernetes will not start new Pods while spec.suspend is true.',
    });
  }
  return failures;
}

/**
 * Analyzer implementation focused on Kubernetes Jobs.
 */
export const JobAnalyzer: Analyzer = {
  name: 'Job',
  async analyze(context: AnalyzerContext): Promise<AnalyzerResult[]> {
    const resources = await listJobs(context);
    return inspect(
      context,
      'Job',
      resources,
      jobFailures,
      async (job, context, failures) => {
        if (context.reads && failures.some(failure => failure.code !== 'suspended')) {
          await warning('Job', job, context, failures);
        }
      },
    );
  },
};
