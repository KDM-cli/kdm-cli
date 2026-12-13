import type { SuggestedFix } from './types';

export interface FixExecutionResult {
  success: boolean;
  message: string;
}

/** Legacy suggestions contain display text only and cannot identify an executable action. */
export async function executeFix(_fix: SuggestedFix): Promise<FixExecutionResult> {
  return { success: false, message: 'Diagnostic suggestions are read-only.' };
}
