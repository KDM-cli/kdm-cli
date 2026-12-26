import type { NDJSONEvent } from '../agent/types';
import type { AnalyzerResult } from '../analyzers/types';

// Progress stays local to this scan. Keep only role states, never messages or tool arguments.
type Progress = Map<string, 'active' | 'done' | 'failed'>;
const runs = new WeakMap<AnalyzerResult, Progress>();

export function clearCouncilProgress(result: AnalyzerResult) {
  runs.delete(result);
}

export function trackCouncil(result: AnalyzerResult, emit?: (event: NDJSONEvent) => void) {
  const roles: Progress = new Map();
  runs.set(result, roles);
  return (event: NDJSONEvent) => {
    if ('role' in event && (!roles.has(event.role) || roles.get(event.role) === 'active')) {
      if (event.event === 'agent_start' || event.event === 'agent_progress') roles.set(event.role, 'active');
      if (event.event === 'agent_complete') roles.set(event.role, 'done');
      if (event.event === 'agent_failed') roles.set(event.role, 'failed');
    }
    emit?.(event);
  };
}

export function councilSummary(result: AnalyzerResult) {
  const roles = runs.get(result);
  if (!roles) return;
  if (!roles.size) return result.consensus ? 'Local rule matched' : 'Council stopped before specialist review';
  const reports = ['runtime', 'config', 'resource'].filter(role => roles.get(role) === 'done');
  const source = reports.length ? reports.map(role => role[0].toUpperCase() + role.slice(1)).join(' + ') : 'No specialist reports';
  if (roles.has('synthesizer')) {
    return source + ' → Lead SRE' + (result.consensus ? ' ✓' : ' · review incomplete');
  }
  return source + (reports.length ? ' · reports ready' : '');
}
