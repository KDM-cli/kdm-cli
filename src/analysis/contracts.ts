import { z } from 'zod';

/** Additive migration boundary; the live legacy pipeline is not switched to v1 yet. */
export const DIAGNOSTIC_SCHEMA_VERSION = 'kdm.diagnostics/v1' as const;
const id = z.string().min(1);
const timestamp = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative().safe();
const positive = z.number().int().positive().safe();

export const resourceRefSchema = z.discriminatedUnion('runtime', [
  z.object({
    runtime: z.literal('kubernetes'), clusterId: id, apiGroup: z.string(),
    apiVersion: id, kind: id, name: id, namespace: id.optional(),
    uid: id.optional(), container: id.optional(),
  }).strict(),
  z.object({
    runtime: z.literal('docker'), daemonId: id, kind: z.literal('Container'),
    name: id, containerId: id.optional(),
  }).strict(),
]);

export const checkIdentitySchema = z.object({
  analyzerId: id, analyzerVersion: id, code: id,
}).strict();

const scopeSchema = z.discriminatedUnion('runtime', [
  z.object({
    runtime: z.literal('kubernetes'), clusterId: id, context: id,
    kubeconfigRef: id.optional(), namespace: id.optional(),
    labelSelector: id.optional(),
  }).strict(),
  z.object({ runtime: z.literal('docker'), daemonId: id }).strict(),
]);

const modeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('scan'), followUp: z.literal(false) }).strict(),
  z.object({
    kind: z.literal('explain'), engine: z.enum(['provider', 'council']),
    backend: id.optional(), model: id.optional(), followUp: z.boolean(),
  }).strict(),
]);

export const diagnosticRequestSchema = z.object({
  schemaVersion: z.literal(DIAGNOSTIC_SCHEMA_VERSION), analysisId: id,
  scope: scopeSchema, target: resourceRefSchema.optional(), filters: z.array(id).min(1),
  mode: modeSchema, output: z.enum(['text', 'json']),
  budgets: z.object({
    timeoutMs: positive, maxConcurrency: positive, maxApiRequests: positive,
    maxEvidenceBytes: positive, maxLogBytes: positive,
  }).strict(),
}).strict().superRefine((request, ctx) => {
  if (request.output === 'json' && request.mode.followUp) {
    ctx.addIssue({ code: 'custom', path: ['mode', 'followUp'], message: 'JSON cannot open follow-up' });
  }
  if (request.target && !inScope(request.target, request.scope)) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: 'Target runtime/cluster differs from session' });
  }
  if (request.target?.runtime === 'kubernetes' && request.scope.runtime === 'kubernetes'
      && request.scope.namespace && request.target.namespace
      && request.target.namespace !== request.scope.namespace) {
    ctx.addIssue({ code: 'custom', path: ['target', 'namespace'], message: 'Target is outside requested namespace' });
  }
});

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(),
  z.array(jsonValue), z.record(z.string(), jsonValue),
]));

export const collectionOutcomeSchema = z.enum([
  'available', 'empty', 'forbidden', 'not_found', 'unsupported', 'timeout', 'cancelled', 'error',
]);

export const evidenceItemSchema = z.object({
  id, subject: resourceRefSchema, source: z.object({
    collector: id, fieldPath: id.optional(), resourceVersion: id.optional(),
  }).strict(),
  startedAt: timestamp, finishedAt: timestamp, outcome: collectionOutcomeSchema,
  // This marker is a boundary promise; actual redaction is implemented in step 5.
  redaction: z.literal('sanitized'), value: z.record(z.string(), jsonValue).optional(),
  error: z.object({ code: id, message: id }).strict().optional(),
}).strict().superRefine((evidence, ctx) => {
  if (Date.parse(evidence.finishedAt) < Date.parse(evidence.startedAt)) {
    ctx.addIssue({ code: 'custom', path: ['finishedAt'], message: 'Collection interval is reversed' });
  }
  const success = evidence.outcome === 'available' || evidence.outcome === 'empty';
  if (!success && (!evidence.error || evidence.value !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Unavailable evidence requires an error and no invented value' });
  }
  if (success && evidence.error) {
    ctx.addIssue({ code: 'custom', path: ['error'], message: 'Successful collection cannot carry an error' });
  }
});

export const diagnosticFindingSchema = z.object({
  id, check: checkIdentitySchema, subject: resourceRefSchema,
  severity: z.enum(['info', 'warning', 'error', 'critical']), category: id, text: id,
  evidenceIds: z.array(id).min(1), relatedResources: z.array(resourceRefSchema),
  // Assigned by the versioned semantic fingerprint implementation in step 5.
  fingerprint: z.object({ version: id, value: id }).strict().optional(),
  suppression: z.object({ reason: id, expiresAt: timestamp.optional() }).strict().optional(),
}).strict().superRefine((finding, ctx) => {
  if (finding.suppression && !finding.fingerprint) {
    ctx.addIssue({ code: 'custom', path: ['suppression'], message: 'Suppression requires a stable fingerprint' });
  }
});

export const diagnosticCoverageSchema = z.object({
  status: z.enum(['complete', 'partial', 'failed', 'cancelled']),
  checks: z.array(z.object({
    analyzerId: id, code: id.optional(),
    outcome: z.enum(['completed', 'failed', 'unsupported', 'skipped', 'cancelled']),
    checkedResources: count, durationMs: count, limitations: z.array(id),
  }).strict()),
  limitations: z.array(id),
}).strict().superRefine((coverage, ctx) => {
  if (coverage.status === 'complete' && (coverage.limitations.length > 0
      || coverage.checks.some(check => check.outcome !== 'completed' || check.limitations.length > 0))) {
    ctx.addIssue({ code: 'custom', path: ['status'], message: 'Incomplete checks cannot claim complete coverage' });
  }
});

export const diagnosticReportSchema = z.object({
  schemaVersion: z.literal(DIAGNOSTIC_SCHEMA_VERSION), request: diagnosticRequestSchema,
  startedAt: timestamp, finishedAt: timestamp,
  evidence: z.array(evidenceItemSchema), findings: z.array(diagnosticFindingSchema),
  coverage: diagnosticCoverageSchema,
  counts: z.object({ total: count, visible: count, suppressed: count }).strict(),
  explanation: z.object({
    status: z.enum(['not_requested', 'skipped', 'completed', 'partial', 'failed', 'cancelled']),
    engine: z.enum(['provider', 'council']).optional(),
    explainedFindingIds: z.array(id), limitations: z.array(id),
  }).strict(),
}).strict().superRefine((report, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (Date.parse(report.finishedAt) < Date.parse(report.startedAt)) issue('Report interval is reversed');
  const evidenceIds = new Set(report.evidence.map(item => item.id));
  const findingIds = new Set(report.findings.map(item => item.id));
  if (evidenceIds.size !== report.evidence.length || findingIds.size !== report.findings.length) {
    issue('Evidence and finding IDs must be unique within their collections');
  }
  const suppressed = report.findings.filter(item => item.suppression).length;
  if (report.counts.total !== report.findings.length || report.counts.suppressed !== suppressed
      || report.counts.visible !== report.findings.length - suppressed) issue('Finding counts are inconsistent');
  for (const item of report.evidence) {
    if (!inScope(item.subject, report.request.scope)) issue('Evidence belongs to another runtime/cluster');
    // not_found is a definitive answer. A missing object the scan needed is reported as a limitation.
    if (report.coverage.status === 'complete' && !['available', 'empty', 'not_found'].includes(item.outcome)) {
      issue('Unavailable evidence cannot claim complete coverage');
    }
  }
  for (const finding of report.findings) {
    if ([finding.subject, ...finding.relatedResources].some(ref => !inScope(ref, report.request.scope))) {
      issue('Finding belongs to another runtime/cluster');
    }
    if (finding.evidenceIds.some(ref => !evidenceIds.has(ref))) issue('Finding references missing evidence');
  }
  const visible = new Set(report.findings.filter(item => !item.suppression).map(item => item.id));
  if (report.explanation.explainedFindingIds.some(ref => !visible.has(ref))) {
    issue('Explanation references a missing or suppressed finding');
  }
  if (report.request.mode.kind === 'scan' && (report.explanation.status !== 'not_requested'
      || report.explanation.engine || report.explanation.explainedFindingIds.length > 0)) {
    issue('Scan mode cannot claim explanation work');
  }
  if (report.request.mode.kind === 'explain' && report.explanation.engine
      && report.explanation.engine !== report.request.mode.engine) issue('Explanation engine differs from request');
});

function inScope(ref: z.infer<typeof resourceRefSchema>, scope: z.infer<typeof scopeSchema>): boolean {
  return (ref.runtime === 'kubernetes' && scope.runtime === 'kubernetes' && ref.clusterId === scope.clusterId)
    || (ref.runtime === 'docker' && scope.runtime === 'docker' && ref.daemonId === scope.daemonId);
}

export type DiagnosticResourceRef = z.infer<typeof resourceRefSchema>;
export type DiagnosticCheckIdentity = z.infer<typeof checkIdentitySchema>;
export type DiagnosticRequest = z.infer<typeof diagnosticRequestSchema>;
export type DiagnosticEvidence = z.infer<typeof evidenceItemSchema>;
export type DiagnosticFinding = z.infer<typeof diagnosticFindingSchema>;
export type DiagnosticCoverage = z.infer<typeof diagnosticCoverageSchema>;
export type DiagnosticReport = z.infer<typeof diagnosticReportSchema>;
