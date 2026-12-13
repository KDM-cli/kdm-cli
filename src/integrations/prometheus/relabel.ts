// Checks adapted from K8sGPT pkg/integration/prometheus/relabel_analyzer.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import type { Failure } from '../../analyzers/types';
export function relabelChecks(job: Record<string, unknown>, index: number, errors: Failure[]) {
  for (const field of ['relabel_configs', 'metric_relabel_configs']) {
    const rules = job[field];
    if (rules === undefined) continue;
    if (!Array.isArray(rules)) { errors.push({ code: 'relabel-format', text: 'Expected a list at scrape_configs[' + index + '].' + field }); continue; }
    rules.forEach((rule, i) => {
      const path = 'scrape_configs[' + index + '].' + field + '[' + i + ']';
      if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
          (['replace', 'hashmod', 'lowercase', 'uppercase', 'keepequal', 'dropequal'].includes(rule.action ?? 'replace') && !rule.target_label) ||
          rule.action === 'hashmod' && !(Number.isSafeInteger(rule.modulus) && rule.modulus > 0))
        errors.push({ code: 'relabel-rule', text: 'Invalid relabel configuration at ' + path });
    });
  }
}
