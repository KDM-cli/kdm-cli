import type { AnalyzerResult } from '../analyzers/types';
import type { TokenUsage } from '../ai/types';

// Usage belongs to this request, not the cached diagnosis or exported scan.
const meters = new WeakMap<AnalyzerResult, string>();

export function tokenMeter(result: AnalyzerResult) {
  return meters.get(result);
}

export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

export function recordUsage(result: AnalyzerResult, prompt: string, response: string, usage?: TokenUsage) {
  const count = (value?: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const input = usage?.input;
  const output = usage?.output;
  const total = usage?.total;
  if (count(input) && count(output)) {
    const sum = count(total) && total >= input + output ? total : input + output;
    const extra = sum - input - output;
    meters.set(result, `Tokens  ${input} in · ${output} out${extra ? ' · ' + extra + ' other' : ''} · ${sum} total`);
  } else if (count(total)) {
    meters.set(result, `Tokens  ${total} total`);
  } else {
    meters.set(result, `Tokens  ~${estimateTokens(prompt) + estimateTokens(response)} total (estimated)`);
  }
}

export function resetUsage(result: AnalyzerResult, cached = false) {
  if (cached) meters.set(result, 'Cached explanation · 0 new tokens');
  else meters.delete(result);
}
