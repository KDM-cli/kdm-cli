import { describe, expect, it } from 'vitest';
import {
  diagnosticReportSchema, diagnosticRequestSchema, evidenceItemSchema,
} from '../../analysis/contracts';
import golden from './fixtures/diagnostic-v1.json';
import compatibility from './fixtures/migration-compatibility.json';

const report = (name = 'log-check-has-pod-subject') =>
  structuredClone(golden.find(item => item.name === name)!.report);

describe('diagnostic v1 wire contract', () => {
  it.each(golden)('round-trips $name without losing facts', ({ report: value }) => {
    expect(diagnosticReportSchema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it('requires deliberate version migration instead of accepting a future version', () => {
    expect(diagnosticReportSchema.safeParse({ ...report(), schemaVersion: 'kdm.diagnostics/v2' }).success).toBe(false);
  });

  it('does not confuse legacy status-only output with a v1 coverage report', () => {
    expect(diagnosticReportSchema.safeParse(compatibility.legacyReport).success).toBe(false);
  });

  it('retains a Pod subject for a Logs check', () => {
    const parsed = diagnosticReportSchema.parse(report());
    expect(parsed.findings[0].check.analyzerId).toBe('Logs');
    expect(parsed.findings[0].subject.kind).toBe('Pod');
  });

  it('rejects target cluster/namespace expansion at the request boundary', () => {
    const value = report();
    const target = value.findings[0].subject;
    expect(diagnosticRequestSchema.safeParse({
      ...value.request, target: { ...target, clusterId: 'other-cluster' },
    }).success).toBe(false);
    expect(diagnosticRequestSchema.safeParse({
      ...value.request, target: { ...target, namespace: 'other-namespace' },
    }).success).toBe(false);
  });

  it('rejects interactive JSON before execution', () => {
    const value = report().request;
    expect(diagnosticRequestSchema.safeParse({
      ...value, mode: { kind: 'explain', engine: 'provider', followUp: true },
    }).success).toBe(false);
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])('rejects invalid API budgets: %s', maxApiRequests => {
    const value = report().request;
    expect(diagnosticRequestSchema.safeParse({
      ...value, budgets: { ...value.budgets, maxApiRequests },
    }).success).toBe(false);
  });

  it('rejects dangling evidence references and duplicate identities', () => {
    const value = report();
    value.findings[0].evidenceIds = ['invented-evidence'];
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
    const duplicate = report();
    duplicate.evidence.push(structuredClone(duplicate.evidence[0]));
    expect(diagnosticReportSchema.safeParse(duplicate).success).toBe(false);
  });

  it('does not accept cross-cluster evidence', () => {
    const value = report();
    value.evidence[0].subject.clusterId = 'other-cluster';
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });

  it('keeps zero findings distinct from complete coverage', () => {
    const value = report('partial-empty-is-not-healthy');
    expect(diagnosticReportSchema.parse(value).counts.visible).toBe(0);
    value.coverage.status = 'complete';
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });

  it('rejects an unavailable read with an invented value or no error', () => {
    const evidence = report('partial-empty-is-not-healthy').evidence[0];
    expect(evidenceItemSchema.safeParse({ ...evidence, error: undefined }).success).toBe(false);
    expect(evidenceItemSchema.safeParse({ ...evidence, value: { items: [] } }).success).toBe(false);
  });

  it('rejects reversed observation intervals and non-JSON facts', () => {
    const evidence = report().evidence[0];
    expect(evidenceItemSchema.safeParse({
      ...evidence, finishedAt: '2026-12-09T00:00:00Z',
    }).success).toBe(false);
    expect(evidenceItemSchema.safeParse({ ...evidence, value: { callback: () => 'not wire JSON' } }).success).toBe(false);
  });

  it('keeps suppression auditable and refuses to explain suppressed findings', () => {
    const value = report('fully-suppressed-not-resolved');
    const parsed = diagnosticReportSchema.parse(value);
    expect(parsed.counts).toEqual({ total: 1, visible: 0, suppressed: 1 });
    value.explanation.explainedFindingIds = [value.findings[0].id];
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });

  it('requires stable fingerprints for suppression and consistent report counts', () => {
    const value = report('fully-suppressed-not-resolved');
    expect(diagnosticReportSchema.safeParse({
      ...value, findings: [{ ...value.findings[0], fingerprint: undefined }],
    }).success).toBe(false);
    value.counts.total = 0;
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });

  it('rejects explanation work in a scan-only report', () => {
    const value = report();
    value.explanation.status = 'completed';
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });

  it('preserves evidence when explanation fails and requires the requested engine', () => {
    const value = report('explanation-failure-keeps-facts');
    const parsed = diagnosticReportSchema.parse(value);
    expect(parsed.coverage.status).toBe('complete');
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.explanation.status).toBe('failed');
    value.explanation.engine = 'council';
    expect(diagnosticReportSchema.safeParse(value).success).toBe(false);
  });
});
