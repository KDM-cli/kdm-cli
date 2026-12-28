import { getActiveFilters, getConfig, setActiveFilters, setConfigValue } from '../config/store';
import { registry } from '.';
import { createCustomAnalyzer, type CustomAnalyzerConfig } from './custom';

/**
 * Reads the saved custom analyzers.
 * @returns Array of custom analyzer configs.
 */
export const getCustomAnalyzers = (): CustomAnalyzerConfig[] => getConfig().customAnalyzers ?? [];

/**
 * Explains why a name cannot be used for a new custom analyzer.
 * @param name Name to check.
 * @returns The reason, or undefined if the name is free.
 */
export function customNameProblem(name: string): string | undefined {
  if (registry.isBuiltIn(name)) return `Custom analyzer '${name}' conflicts with a built-in analyzer`;
  return getCustomAnalyzers().some(saved => saved.name === name) ? `Custom analyzer '${name}' already exists` : undefined;
}

/**
 * Saves a custom analyzer and makes it available to scans in this process.
 * @param config Name with a command or URL.
 */
export function addCustomAnalyzer(config: CustomAnalyzerConfig): void {
  setConfigValue('customAnalyzers', [...getCustomAnalyzers(), config]);
  registry.register(createCustomAnalyzer(config));
}

/**
 * Removes a custom analyzer.
 * @param name Name of the analyzer.
 * @returns Whether it existed.
 */
export function removeCustomAnalyzer(name: string): boolean {
  const saved = getCustomAnalyzers();
  const kept = saved.filter(analyzer => analyzer.name !== name);
  if (kept.length === saved.length) return false;
  setConfigValue('customAnalyzers', kept);
  registry.unregister(name);
  // A filter without an analyzer would mark every later scan as incomplete.
  const active = getActiveFilters();
  if (active.includes(name)) setActiveFilters(active.filter(filter => filter !== name));
  return true;
}
