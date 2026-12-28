import { relatedSymptoms } from './workloads';
import { AnalysisOutput } from './types';
import { AnalyzerResult, Failure } from '../analyzers/types';
import chalk from 'chalk';
import { tokenMeter } from './token-usage';

/** Replaces values marked sensitive with their masked form. */
export function redactSensitive(value: string, sensitive?: { unmasked: string; masked: string }[]): string {
  if (!sensitive?.length) return value;
  return sensitive.reduce(
    (acc, pair) => (pair.unmasked ? acc.split(pair.unmasked).join(pair.masked) : acc),
    value
  );
}

function formatSummary(output: AnalysisOutput): string {
  if (output.coverage && output.coverage.status !== 'complete') {
    return chalk.yellow(`Scan ${output.coverage.status}. Workload findings: ${output.problems}. Coverage is incomplete.`);
  }
  if (output.counts?.suppressed && !output.problems) return chalk.yellow('All detected findings are suppressed');
  if (output.status === 'OK') {
    return chalk.green('No problems detected');
  }
  if (output.results.some(row => row.errors.some(error => error.severity === 'info'))) {
    return chalk.yellow(`${output.problems} ${output.problems === 1 ? 'finding' : 'findings'}`);
  }
  return chalk.yellow(
    `${output.problems} ${output.problems === 1 ? 'problem' : 'problems'} detected`
  );
}

function formatWarnings(errors: string[]): string[] {
  return [
    '',
    chalk.yellow('Warnings / Errors:'),
    ...errors.map((err) => `- ${chalk.yellow(err)}`),
  ];
}

function formatFailure(failure: Failure): string[] {
  const lines: string[] = [];
  const text = redactSensitive(failure.text, failure.sensitive);
  lines.push(failure.severity === 'info' ? '  - ' + chalk.cyan('Info: ' + text)
    : failure.severity === 'warning' ? '  - ' + chalk.yellow('Warning: ' + text) : '  - ' + chalk.red('Error: ' + text));
  if (failure.fingerprint) lines.push('    Fingerprint: ' + failure.fingerprint);
  if (failure.kubernetesDoc) {
    lines.push(
      `    ${chalk.red('Kubernetes Doc:')} ${chalk.red(redactSensitive(failure.kubernetesDoc, failure.sensitive))}`
    );
  }
  return lines;
}

function formatResult(res: AnalyzerResult, index: number, symptom?: string): string[] {
  const parentPart = res.parentObject ? ` (${res.parentObject})` : '';
  const nsPart = res.namespace ? ` [${res.namespace}]` : '';
  const lines: string[] = [
    '',
    chalk.cyan(`${index + 1}. ${res.kind}/${res.name}`) + chalk.dim(nsPart + parentPart),
    ...res.errors.flatMap(formatFailure),
  ];
  if (symptom) lines.push(chalk.dim('  Related: ' + symptom));
  const meter = tokenMeter(res);
  if (meter) lines.push(chalk.dim(meter));
  if (res.details) {
    lines.push(chalk.green(res.details));
  }
  return lines;
}

function formatStats(stats: NonNullable<AnalysisOutput['stats']>): string[] {
  return [
    '',
    chalk.yellow(
      'The stats mode allows for debugging and understanding the time taken by an analysis by displaying the statistics of each analyzer.'
    ),
    ...stats.map((stat) => `- Analyzer ${chalk.yellow(stat.analyzer)} took ${stat.durationMs}ms`),
  ];
}

export function formatTextOutput(output: AnalysisOutput): string {
  const lines: string[] = [formatSummary(output)];

  if (output.counts?.suppressed) lines.push(`Findings: ${output.counts.visible} visible, ${output.counts.suppressed} suppressed`);
  if (output.explanation && !['not_requested', 'completed'].includes(output.explanation.status)) {
    lines.push('Explanation: ' + output.explanation.status);
  }
  if (output.documentation && output.documentation !== 'available') lines.push('Documentation: ' + output.documentation);
  if (output.provider) {
    lines.push(`AI Provider: ${chalk.yellow(output.provider)}`);
  }

  if (output.errors?.length) {
    lines.push(...formatWarnings(output.errors));
  }

  if (output.results?.length) {
    const findings = new Map(output.findings?.map(f => [f.id, f]));
    lines.push(...output.results.flatMap((row, i) => formatResult(row, i, relatedSymptoms(row, findings)[0]?.text)));
  }

  if (output.stats?.length) {
    lines.push(...formatStats(output.stats));
  }

  return lines.join('\n');
}

export function formatJsonOutput(output: AnalysisOutput): string {
  return JSON.stringify(output, null, 2);
}
