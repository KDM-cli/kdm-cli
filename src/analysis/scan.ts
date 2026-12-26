import { listReplicaSets } from '../kubernetes/resources';
import { connectSymptoms } from './workloads';
import { activeExclusions, classifyFinding } from './exclusions';
import { attachReferences } from '../kubernetes/api-reference';
import { RequestReads, readObject } from '../kubernetes/reads';
import { registry } from '../analyzers';
import type { AnalyzerContext } from '../analyzers/types';
import { getK8sApi } from '../kubernetes/client';
import { diagnosticReportSchema, DIAGNOSTIC_SCHEMA_VERSION, diagnosticRequestSchema, diagnosticCoverageSchema, type DiagnosticCoverage, type DiagnosticRequest } from './contracts';
import { resolveRequest } from './request';
import { selectTarget, subjectKind, targetApiVersion } from './targets';
import type { AnalysisOptions, AnalysisOutput, DiagnosticEvidence } from './types';
import { interruptible } from '../kubernetes/deadline';
import { EvidenceStore, describeError, compare, isConclusive } from './evidence';
import { normalize, type Batch } from './normalize';

export async function scan(
  options: AnalysisOptions,
  verifySelection?: (selected: NonNullable<AnalyzerContext['selected']>) => boolean,
) {
  const startedAt = new Date().toISOString();
  options.onProgress?.('1/3  Reading Kubernetes resources · 0 AI tokens');
  const request = resolveRequest(options);
  const rules = activeExclusions(request.exclusions ?? []);
  const timeout = AbortSignal.timeout(options.scanTimeoutMs ?? 120000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const errors: string[] = [];
  const batches: Batch[] = [];
  const checks: DiagnosticCoverage['checks'] = [];
  let bound: DiagnosticRequest | undefined;
  const evidence = new EvidenceStore(() => bound?.scope.runtime === 'kubernetes' ? bound.scope.clusterId : 'unverified',
    request.limits.maxEvidenceBytes, request.limits.maxCacheBytes);
  const parents: DiagnosticEvidence[] = [];
  let namespaceQueried = false;
  let namespaceObserved = false;
  let succeeded = false;
  const reportReadError = (source: string, error: unknown) => {
    if (!signal.aborted) errors.push(source + ': ' + describeError(error));
  };
  let context: AnalyzerContext = {
    ...request.context, authorizedNamespace: options.builtInsOnly ? request.context.namespace : undefined, signal, reportReadError,
    reads: new RequestReads(request.maxConcurrency, request.maxApiRequests, signal, request.limits, evidence),
    evidence, references: new WeakMap(), eventSources: new WeakMap(), containers: new WeakMap(), requirement: kind => registry.requirement(kind),
    onParents(objects) {
      for (const object of objects) {
        const item = evidence.forObject(object);
        if (item) parents.push(item);
      }
    },
    clientSession: { signal, onResolve(identity) { bound = request.bind(identity); } },
    onList(kind, count) {
      if (registry.isClusterKind(kind)) return;
      namespaceQueried = true;
      namespaceObserved ||= count > 0;
    },
  };
  let filters = request.filters;
  if (request.target) {
    try {
      const target = await interruptible(signal, () => selectTarget(request.target!, filters, context, options.expectedTargetUid));
      filters = target.filters;
      context = target.context;
      if (bound?.scope.runtime === 'kubernetes') {
        const observed = evidence.forObject(target.root)?.subject;
        const parts = (target.root.apiVersion || targetApiVersion(target.kind)).split('/');
        const ref = {
          runtime: 'kubernetes', clusterId: bound.scope.clusterId, kind: target.kind,
          apiVersion: parts.pop()!, apiGroup: parts.join('/'), name: request.target.name,
          namespace: target.root.metadata?.namespace, uid: target.root.metadata?.uid,
        };
        bound = diagnosticRequestSchema.parse({ ...bound, target: observed ?? ref });
      }
    } catch (error) {
      reportReadError('Target', error);
      filters = [];
    }
  }

  let next = 0;
  let finished = 0;
  const showChecks = () => options.onProgress?.(
    `2/3  Checking ${filters.length === 1 ? filters[0] : 'resources'} · ${finished}/${filters.length} checks finished`
  );
  if (filters.length) showChecks();
  async function worker() {
    while (!signal.aborted && next < filters.length) {
      const analyzerId = filters[next++];
      const analyzer = options.builtInsOnly ? registry.trusted(analyzerId) : registry.get(analyzerId);
      const check: DiagnosticCoverage['checks'][number] = {
        analyzerId, outcome: 'completed', checkedResources: 0, durationMs: 0, limitations: [],
      };
      checks.push(check);
      if (!analyzer) {
        finished++;
        showChecks();
        check.outcome = 'unsupported';
        check.limitations.push('Unknown filter: ' + analyzerId);
        continue;
      }
      const start = performance.now();
      const startedAt = new Date().toISOString();
      const observations: Batch['observations'] = new Set();
      const selected = context.selected?.get(subjectKind(analyzerId));
      check.checkedResources = selected?.length ?? 0;
      try {
        const found = await interruptible(signal, () => analyzer.analyze({
          ...context, onEvidence: item => observations.add(item),
          onList(kind, count) {
            context.onList?.(kind, count);
            if (kind === subjectKind(analyzerId)) check.checkedResources += count;
          },
          reportReadError(source, error) {
            if (!signal.aborted) check.limitations.push(source + ': ' + describeError(error));
          },
        }));
        batches.push({ analyzerId, startedAt, finishedAt: new Date().toISOString(), raw: found,
          observations, limitations: [], parents });
      } catch (error) {
        const reason = describeError(error);
        check.outcome = signal.aborted && !timeout.aborted ? 'cancelled'
          : reason.startsWith('Unsupported') ? 'unsupported' : 'failed';
        check.limitations.push('Analyzer ' + analyzerId + ' failed: ' + reason);
      }
      check.durationMs = Math.round(performance.now() - start);
      finished++;
      showChecks();
    }
  }
  await Promise.all(Array.from({ length: Math.min(request.maxConcurrency, filters.length) }, worker));
  // Resolve missing controller edges only for scans with both Pod and Deployment failures.
  const reported = (kind: string) => batches.some(b => b.analyzerId === kind && Array.isArray(b.raw) && b.raw.length);
  if (!signal.aborted && !request.target && !filters.includes('ReplicaSet') && reported('Pod') &&
      reported('Deployment') && evidence.workloads.needsReplicaSets) {
    try {
      await interruptible(signal, () => listReplicaSets(context));
    } catch (error) {
      reportReadError('Deployment owner lookup', error);
    }
  }
  options.onProgress?.('3/3  Reviewing findings…');
  batches.sort((a, b) => compare(a.analyzerId, b.analyzerId));
  const normalized = normalize(batches, context, evidence);
  const findings = normalized.findings;
  for (const finding of findings) classifyFinding(finding, rules);
  const byId = new Map(findings.map(finding => [finding.id, finding]));
  const results = normalized.results.flatMap(row => {
    const visible = row.errors.filter(error => !byId.get(error.findingId!)!.suppression);
    if (!visible.length) return [];
    for (const error of visible) {
      const finding = byId.get(error.findingId!)!;
      error.fingerprint = 'v1:' + finding.fingerprint!.value;
      error.evidenceIds = finding.evidenceIds;
    }
    return [{ ...row, details: visible.length === row.errors.length ? row.details : undefined, errors: visible }];
  });
  connectSymptoms(results, byId, normalized.controllers);
  for (const batch of batches) {
    const check = checks.find(c => c.analyzerId === batch.analyzerId)!;
    if (batch.limitations.length) check.outcome = 'failed';
    else succeeded = true;
    check.limitations.push(...batch.limitations);
  }
  succeeded ||= findings.length > 0;
  // Kubernetes LIST can return an empty array for a nonexistent namespace.
  if (!signal.aborted && context.namespace && namespaceQueried && !namespaceObserved) {
    const namespace = context.namespace;
    try {
      await interruptible(signal, () => readObject(context, { kind: 'Namespace', apiVersion: 'v1', name: namespace,
        collector: 'get', fieldPath: 'metadata' },
        () => getK8sApi(context).readNamespace({ name: namespace })));
    } catch (error) {
      reportReadError('Cannot verify empty namespace ' + namespace, error);
      succeeded = findings.length > 0;
    }
  }
  if (signal.aborted) {
    errors.push(timeout.aborted ? 'Scan timed out' : 'Scan cancelled');
    for (const analyzerId of filters.slice(next)) {
      checks.push({ analyzerId, outcome: 'skipped', checkedResources: 0, durationMs: 0, limitations: ['Scan stopped'] });
    }
  }
  if (evidence.truncated) errors.push('Evidence byte limit reached. Observations were truncated.');
  for (const check of checks) {
    check.limitations.sort();
    errors.push(...check.limitations);
  }
  errors.sort();
  const observations = evidence.values();
  if (!errors.length && observations.some(item => !isConclusive(item.outcome))) {
    errors.push('One or more collection requests were unsuccessful');
  }
  const incomplete = errors.length > 0;
  const status = signal.aborted && !timeout.aborted ? 'cancelled'
    : !incomplete ? 'complete' : succeeded ? 'partial' : 'failed';
  const coverage = diagnosticCoverageSchema.parse({
    status,
    checks, limitations: [...errors],
  });
  const problems = results.reduce((sum, item) => sum + item.errors.length, 0);
  const output: AnalysisOutput = {
    errors, results, findings, evidence: observations, problems, coverage, analysisId: request.analysisId,
    ...(bound && { scope: bound.scope, target: bound.target }),
    mode: request.mode.kind === 'scan' ? 'scan' : request.mode.engine,
    status: findings.length || coverage.status !== 'complete' ? 'ProblemDetected' : 'OK',
    ...(options.withStats && { stats: checks.map(({ analyzerId, durationMs }) => ({ analyzer: analyzerId, durationMs })) }),
  };
  output.counts = { total: findings.length, visible: problems, suppressed: findings.length - problems };
  output.explanation = { status: request.mode.kind === 'scan' ? 'not_requested' : options.signal?.aborted ? 'cancelled' : 'skipped', explainedFindingIds: [], limitations: [] };
  if (options.withDocs && problems && !signal.aborted) {
    output.documentation = bound ? await attachReferences(context, results, byId, signal, observations) : 'unavailable';
  }
  output.requestedFilters = request.filters;
  output.finishedAt = new Date().toISOString();
  // This is the collection stage. Explanation runs later on the legacy projection.
  const report = bound && diagnosticReportSchema.parse({
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION, request: bound, startedAt, finishedAt: output.finishedAt,
    evidence: output.evidence, findings, coverage,
    counts: output.counts, explanation: output.explanation,
  });
  // Verify against the same UID-scoped objects the analyzers checked. Raw Pod
  // specs stay inside this scan and never enter the report or council payload.
  const selectionVerified = verifySelection && coverage.status === 'complete' &&
    !signal.aborted && !!context.selected && verifySelection(context.selected);
  return { output, request: bound, report, stopped: signal.aborted, selectionVerified };
}
