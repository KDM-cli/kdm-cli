import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { runAnalysis } from '../analysis/analysis';
import { describeError } from '../analysis/evidence';
import { redactSensitive } from '../analysis/output';
import { podCause } from '../analysis/pod-cause';
import type { AnalysisOptions, AnalysisOutput } from '../analysis/types';
import type { NDJSONEvent } from '../agent/types';
import { restartWorkload } from '../monitor/restart';
import { applyFix, confirmFix, FIX_TIMEOUT_MS, followFix, loadFix, rescanFix, type Fix } from '../remediation/fix';
import { fixMessage } from '../remediation/workload-fix';
import { analysisRequest, presentReport, resourceName } from './web-data';
import { Recent, RequestError } from './web-request';

/** One line of a streamed response. */
export type StreamMessage =
  | { type: 'progress'; message: string }
  | { type: 'council'; event: NDJSONEvent }
  | ({ type: 'result'; scanId: string; outcome?: { resolved: boolean; text: string } } & ReturnType<typeof presentReport>)
  | { type: 'chat'; chatId: string }
  | { type: 'answer'; text: string; diff?: string }
  | { type: 'error'; message: string };

/** Work that reports progress. The signal aborts when the browser closes the request. */
export type StreamTask = (send: (message: StreamMessage) => void, signal: AbortSignal) => Promise<void>;

/** Description of a fix for the browser. */
export type WebFix = Awaited<ReturnType<typeof openFix>>;
/** A change that passed the dry run. */
export type WebReview = Awaited<ReturnType<typeof reviewFix>>;

interface SavedScan { output: AnalysisOutput; options: AnalysisOptions }
interface OpenFix { fix: Fix; scan: SavedScan; review?: { id: string; input: string } }

/** Fixes and follow-up questions need the original report, which holds values the browser must not see. */
export const scans = new Recent<SavedScan>(10, 'This report is no longer available. Run the scan again.');
const fixes = new Recent<OpenFix>(10, 'This fix has expired. Open it again.');

/**
 * Validates a scan request.
 * @param input Request body.
 * @returns The scan, which streams its progress and then the report.
 */
export function analyzeTask(input: unknown): StreamTask {
  const options = analysisRequest(input);
  return async (send, signal) => {
    const output = await runAnalysis({
      ...options, signal,
      onProgress: message => send({ type: 'progress', message }),
      onCouncilEvent: event => send({ type: 'council', event }),
    });
    send({ type: 'result', scanId: scans.add({ output, options }), ...presentReport(output) });
  };
}

const restartSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pod'), name: resourceName, namespace: resourceName }).strict(),
  z.object({ kind: z.literal('container'), name: resourceName }).strict(),
]);

/**
 * Restarts a container or deletes a Pod.
 * @param input Kind, name and namespace.
 * @returns Message that says what happened.
 */
export async function restart(input: unknown) {
  const workload = restartSchema.parse(input);
  const message = await restartWorkload(workload.kind === 'pod' ? workload : { name: workload.name, id: workload.name });
  return { message };
}

/** Fix texts name the keys of the terminal dashboard. The browser has none, so say the same in words. */
const withoutKeys = (text: string) => text.replace('Press a again after this one', 'Open the fix again after this one')
  .replace(/press e or c( first)? for advice/i, (match, first = '') => (match.startsWith('P') ? 'S' : 's') + 'can with an AI explanation' + first + ' for advice');

/** Runs a step of a fix and explains its failure the way the terminal does. */
async function fixStep<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new RequestError(409, withoutKeys(fixMessage(error)));
  }
}

const openSchema = z.object({ scanId: z.uuid(), result: z.int().min(0), finding: z.int().min(0) }).strict();

/**
 * Checks the live resource behind a finding and offers a change. Nothing is written.
 * @param input Scan id with the position of the finding in its report.
 * @returns What the browser shows, and the id of the fix.
 */
export async function openFix(input: unknown) {
  const { scanId, result, finding } = openSchema.parse(input);
  const scan = scans.get(scanId);
  const row = scan.output.results[result];
  const failure = row?.errors[finding];
  if (!failure) throw new RequestError(404, 'This finding is not in the report.');
  const cause = podCause(scan.output, row, failure);
  const fix = await fixStep(() => loadFix({ ...scan, cause, failure }, AbortSignal.timeout(FIX_TIMEOUT_MS)));
  const fixId = fixes.add({ fix, scan });
  setTimeout(() => fixes.delete(fixId), FIX_TIMEOUT_MS).unref();
  const { context, target, container, warning, current, suggested, prompt, secret, logs, likely, history } = fix;
  return { fixId, context, target, container, warning, current, suggested, prompt, secret, logs, likely, history,
    note: withoutKeys(fix.note), summary: redactSensitive(fix.summary, failure.sensitive) };
}

const reviewSchema = z.object({ fixId: z.uuid(), input: z.string().max(65536) }).strict();

/**
 * Checks a value with a server dry run.
 * @param input Fix id and the value.
 * @returns The exact change. Its id is needed to apply it. The value itself is not sent back, since it can be a secret.
 */
export async function reviewFix(input: unknown) {
  const request = reviewSchema.parse(input);
  const open = fixes.get(request.fixId);
  open.review = undefined;
  const { input: reviewed, ...review } = await fixStep(() => open.fix.preview(open.fix.secret ? request.input : request.input.trim()));
  const reviewId = randomUUID();
  open.review = { id: reviewId, input: reviewed };
  return { reviewId, ...review };
}

let applying = 0;
/** Whether an approved change is being applied. Stopping KDM now could leave a Pod deleted. */
export const isApplying = () => applying > 0;

const applySchema = z.object({ fixId: z.uuid(), reviewId: z.uuid() }).strict();

/**
 * Validates an approval. Each review can be applied once.
 * @param input Fix id and review id.
 * @returns The change, which streams its progress and then a fresh report.
 */
export function applyTask(input: unknown): StreamTask {
  const { fixId, reviewId } = applySchema.parse(input);
  const { fix, scan, review } = fixes.get(fixId);
  if (review?.id !== reviewId) throw new RequestError(409, 'Preview the exact change before applying.');
  fixes.delete(fixId);
  return async (send, signal) => {
    const progress = (message: string) => send({ type: 'progress', message });
    // An approved change runs to its end even if the browser goes away. Stopping halfway could leave a Pod deleted.
    applying++;
    const applied = await applyFix(fix, review.input, progress).finally(() => { applying--; });
    progress('Refreshing cluster findings…');
    try {
      const options = followFix(scan.output, scan.options, applied.target);
      const output = await rescanFix(scan.output, { ...options, onProgress: progress, signal });
      const { status, text } = confirmFix(scan.output, output, applied);
      send({ type: 'result', scanId: scans.add({ output, options }), outcome: { resolved: status === 'resolved', text }, ...presentReport(output) });
    } catch (error) {
      const change = applied.verified ? 'The change was applied, but its result is unverified.' : applied.message;
      send({ type: 'error', message: change + ' The scan afterwards failed: ' + describeError(error) });
    }
  };
}
