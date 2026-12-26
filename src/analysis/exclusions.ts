import { z } from 'zod';
import { clean, stableId } from './evidence';
import type { DiagnosticFinding } from './contracts';

const rule = z.object({
  fingerprint: z.string().regex(/^v1:[a-f0-9]{64}$/),
  reason: z.string().trim().min(1).max(512),
  expiresAt: z.union([z.string().date(), z.string().datetime({ offset: true })]).optional(),
}).strict();

export type Exclusion = z.infer<typeof rule>;

export function activeExclusions(input: unknown, now = Date.now()) {
  const active = new Map<string, NonNullable<DiagnosticFinding['suppression']>>();
  const seen = new Set<string>();
  for (const entry of z.array(rule).parse(input)) {
    if (seen.has(entry.fingerprint)) throw new Error('Duplicate exclusion fingerprint');
    seen.add(entry.fingerprint);
    // A date-only rule covers the entire UTC calendar day.
    let expiresAt: string | undefined;
    if (entry.expiresAt) {
      const end = entry.expiresAt.length === 10
        ? Date.parse(entry.expiresAt + 'T00:00:00Z') + 86400000
        : Date.parse(entry.expiresAt);
      if (!Number.isFinite(end)) throw new Error('Invalid exclusion expiry');
      if (end <= now) continue;
      expiresAt = new Date(end).toISOString();
    }
    active.set(entry.fingerprint, { reason: clean(entry.reason), expiresAt });
  }
  return active;
}

export function classifyFinding(finding: DiagnosticFinding, rules: ReturnType<typeof activeExclusions>) {
  const ref = finding.subject;
  const identity = ref.runtime === 'kubernetes'
    ? [ref.runtime, ref.clusterId, ref.apiGroup, ref.kind, ref.namespace, ref.name, ref.container]
    : [ref.runtime, ref.daemonId, ref.kind, ref.name];
  const { analyzerId, code } = finding.check;
  const value = stableId(['v1', identity, analyzerId, code, code.endsWith('.diagnostic') ? finding.text : null]);
  finding.fingerprint = { version: 'v1', value };
  if (ref.runtime === 'kubernetes' && ref.clusterId === 'unverified') return;
  const suppression = rules.get('v1:' + value);
  if (suppression) finding.suppression = suppression;
}
