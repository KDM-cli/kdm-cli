import { runAnalysis } from '../analysis/analysis';
import type { PodCause } from '../analysis/pod-cause';
import type { AnalysisOptions, AnalysisOutput, DiagnosticResourceRef } from '../analysis/types';
import type { Failure } from '../analyzers/types';
import type { CrashCause } from './crash-cause';
import { applyGuidedFix, prepareGuidedFix, previewGuidedFix } from './guided-fix';
import { applyAndVerify, fixMessage, prepareFix, previewFix, UnsupportedFixError } from './workload-fix';

/** Time allowed for one fix, from the first check to the last. */
export const FIX_TIMEOUT_MS = 300000;

/** Resource that a fix changes. */
export type FixTarget = { kind: string; name: string; namespace: string; uid: string };
/** Change that passed the server dry run. */
export type FixReview = { input: string; field: string; old?: string | number; value: string | number; destructive?: boolean };
/** Reports what an accepted fix is doing. */
export type FixProgress = (message: string, stage: 'apply' | 'verify') => void;

/** A fix that is ready for a value. Nothing is written before `apply`, which needs a `preview` of the same value. */
export type Fix = {
  summary: string; context: string; target: FixTarget; container?: string; warning: string; note: string;
  current?: string; suggested: string; prompt: string; secret?: boolean; logs?: string[]; likely?: CrashCause; history?: string;
  preview: (input: string) => Promise<FixReview>;
  apply: (input: string, progress: FixProgress) => Promise<{ verified: boolean; target: FixTarget }>;
};

/** The finding to fix and the scan that reported it. */
export interface FixRequest {
  output: AnalysisOutput;
  options: AnalysisOptions;
  cause?: PodCause;
  failure: Failure;
}

const NOTES = {
  memory: 'Suggested limit is twice the current limit. Check capacity and usage before applying.',
  image: 'Use a trusted image. A registry access failure may need credentials instead.',
  readiness: 'Confirm the app serves this health endpoint before changing the probe.',
};

/**
 * Checks the live resource and finds the change that fits the finding.
 * @param request Finding and the scan that reported it.
 * @param signal Ends the whole fix.
 * @returns The fix. Nothing is changed yet.
 */
export async function loadFix({ output, options, cause, failure }: FixRequest, signal: AbortSignal): Promise<Fix> {
  if (cause) {
    try {
      const draft = await prepareFix(output, options, cause, signal);
      return {
        ...draft, context: draft.session.context, summary: cause.summary, container: cause.container,
        note: draft.history ? 'Check actual usage before raising it again.' : NOTES[cause.fault],
        warning: draft.target.kind === 'Pod' ? 'Changing the image restarts this container.'
          : 'This updates the Pod template for all replicas and can trigger a rollout.',
        preview: input => previewFix(draft, input),
        apply: async (input, progress) => ({ verified: await applyAndVerify(draft, input, progress), target: draft.target }),
      };
    } catch (error) {
      if (!(error instanceof UnsupportedFixError)) throw error;
    }
  }
  const draft = await prepareGuidedFix(output, options, failure, signal);
  return { ...draft, preview: input => previewGuidedFix(draft, input), apply: (input, progress) => applyGuidedFix(draft, input, progress) };
}

/** Outcome of an accepted fix, before the next scan confirms it. */
export interface AppliedFix { verified: boolean; message: string; target: FixTarget }

/**
 * Applies a reviewed fix. A failure is reported in the outcome, because the cluster may already have changed.
 * @param fix The fix.
 * @param input Value that was reviewed.
 * @param progress Reports each stage.
 * @returns What happened and which resource to scan again.
 */
export async function applyFix(fix: Fix, input: string, progress: FixProgress): Promise<AppliedFix> {
  try {
    const { verified, target } = await fix.apply(input, progress);
    const name = target.kind + '/' + target.name;
    return { verified, target, message: verified ? 'Resolved · ' + name + ' passed the rescan.'
      : 'Patch accepted · ' + name + ' has not passed verification. Check the refreshed findings.' };
  } catch (error) {
    return { verified: false, target: fix.target, message: 'Resolution unverified. ' + fixMessage(error) };
  }
}

/** What the scan after a fix showed. */
export interface FixOutcome { status: 'resolved' | 'remaining' | 'incomplete' | 'unverified'; text: string }

const isResource = (ref: DiagnosticResourceRef | undefined, target: FixTarget) => ref?.runtime === 'kubernetes' &&
  ref.namespace === target.namespace && ref.kind === target.kind && ref.name === target.name;

/**
 * Chooses what to scan after a fix. A rollout can replace the scanned Pod or ReplicaSet, so follow its verified controller.
 * @param before Report that the fix came from.
 * @param options Options of that scan.
 * @param target Resource that was changed.
 * @returns Options for the next scan.
 */
export function followFix(before: AnalysisOutput, options: AnalysisOptions, target: FixTarget): AnalysisOptions {
  const scanned = before.target;
  if (scanned?.runtime !== 'kubernetes') return options;
  const replaced = scanned.uid !== target.uid && (scanned.kind === 'Pod' || scanned.kind === 'ReplicaSet');
  return { ...options, namespace: target.namespace, expectedTargetUid: target.uid,
    ...(replaced && { targetResource: target.kind + '/' + target.name, resourceName: target.name, filters: [target.kind] }),
  };
}

/**
 * Scans the same cluster again after a fix.
 * @param before Report that the fix came from.
 * @param options Options from {@link followFix}.
 * @returns The new report, without AI explanations.
 */
export function rescanFix(before: AnalysisOutput, options: AnalysisOptions): Promise<AnalysisOutput> {
  const scope = before.scope;
  if (scope?.runtime !== 'kubernetes') throw new Error('Missing verified cluster scope.');
  return runAnalysis({
    ...options, kubecontext: scope.context, expectedClusterId: scope.clusterId,
    namespace: before.target?.runtime === 'kubernetes' ? options.namespace : scope.namespace ?? '',
    explain: false, multiAgent: false, followUp: false,
  });
}

/**
 * Compares a fix with the scan that followed it. Only a complete scan of the same resource can confirm it.
 * @param before Report that the fix came from.
 * @param fresh Report after the fix.
 * @param applied Outcome of the fix.
 * @returns Whether the problem is resolved, and the message to show.
 */
export function confirmFix(before: AnalysisOutput, fresh: AnalysisOutput, { verified, message, target }: AppliedFix): FixOutcome {
  if (!verified) return { status: 'unverified', text: message };
  const sameCluster = fresh.scope?.runtime === 'kubernetes' && before.scope?.runtime === 'kubernetes' && fresh.scope.clusterId === before.scope.clusterId;
  const sameTarget = before.target?.runtime !== 'kubernetes' ||
    (isResource(fresh.target, target) && fresh.target?.runtime === 'kubernetes' && fresh.target.uid === target.uid);
  const remaining = fresh.findings?.some(finding => finding.severity !== 'info' &&
    [finding.subject, ...finding.relatedResources].some(ref => isResource(ref, target)));
  if (remaining) return { status: 'remaining', text: 'The refreshed scan still reports a workload issue.' };
  if (!fresh.findings || fresh.coverage?.status !== 'complete' || !sameCluster || !sameTarget) {
    return { status: 'incomplete', text: 'Refresh incomplete. Resolution unverified.' };
  }
  return { status: 'resolved', text: message };
}
