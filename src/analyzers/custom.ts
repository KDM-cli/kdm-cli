import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import type { Analyzer, AnalyzerContext, AnalyzerResult } from './types';

const execAsync = promisify(exec);
const maxBytes = 1024 * 1024;
const timeout = 30000;

export interface CustomAnalyzerConfig {
  name: string;
  command?: string;
  url?: string;
}

async function boundedBody(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('Custom HTTP response exceeds byte limit');
      }
      chunks.push(Buffer.from(value));
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    reader.releaseLock();
  }
}

async function execute(config: CustomAnalyzerConfig, context: AnalyzerContext) {
  const deadline = AbortSignal.timeout(timeout);
  const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
  if (config.command) {
    try {
      const { stdout } = await execAsync(config.command, { timeout, signal, maxBuffer: maxBytes });
      return stdout;
    } catch {
      // Command lines, stderr and stdout can all contain credentials.
      throw new Error('Command failed, timed out or exceeded output limit');
    }
  }
  if (!config.url) throw new Error('Custom analyzer has neither command nor URL');
  const response = await fetch(config.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ namespace: context.namespace }), signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(('HTTP ' + response.status + ' ' + response.statusText).trim());
  }
  return boundedBody(response);
}

export function createCustomAnalyzer(config: CustomAnalyzerConfig): Analyzer {
  return {
    name: config.name,
    async analyze(context): Promise<AnalyzerResult[]> {
      try {
        const text = (await execute(config, context)).trim();
        if (!text && !context.reportReadError) return [];
        let parsed;
        try { parsed = JSON.parse(text); }
        catch { throw new Error('Invalid custom analyzer JSON'); }
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch (error) {
        if (context.reportReadError) throw error;
        // Preserve the standalone dashboard adapter. Scans classify failures separately.
        const action = config.url ? 'HTTP call failed' : 'failed';
        return [{ kind: 'Custom', name: config.name,
          errors: [{ text: "Custom analyzer '" + config.name + "' " + action + ': ' + (error as Error).message }] }];
      }
    },
  };
}
