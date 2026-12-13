// Checks adapted from K8sGPT pkg/analyzer/nodepool.go (Apache-2.0). See THIRD_PARTY_NOTICES.md.
import { api, conditions, optional, reportCondition } from './optional-resource';

// Compare decimal coefficients exactly, including values above Number.MAX_SAFE_INTEGER.
function quantity(input: unknown) {
  if (typeof input !== 'string' && typeof input !== 'number') return;
  const text = String(input);
  if (text.length > 128 || typeof input === 'number' && input >= Number.MAX_SAFE_INTEGER) return;
  const match = /^\+?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+|[numkMGTPE]|[KMGTPE]i)?$/.exec(text);
  if (!match) return;
  const [whole, fraction = ''] = match[1].split('.');
  const suffix = match[2] ?? '';
  let coefficient = BigInt(whole + fraction);
  let exponent = -fraction.length;
  if (suffix.endsWith('i')) coefficient *= 1024n ** BigInt('KMGTPE'.indexOf(suffix[0]) + 1);
  else if (/^[eE][+-]?\d+$/.test(suffix)) exponent += Number(suffix.slice(1));
  else if (suffix) exponent += ({ n: -9, u: -6, m: -3, k: 3, M: 6, G: 9, T: 12, P: 15, E: 18 } as Record<string, number>)[suffix];
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return;
  return { coefficient, exponent };
}

export const nodePool = optional(api('NodePool', 'karpenter.sh/v1', true), (obj, _, errors) => {
  for (const c of conditions(obj)) if (c.type === 'Ready' && c.status === 'False') reportCondition(errors, c);
  for (const name of Object.keys(obj.spec?.limits ?? {}).sort()) {
    const limit = quantity(obj.spec!.limits[name]);
    const used = quantity(obj.status?.resources?.[name]);
    if (!limit?.coefficient || !used) continue;
    const scale = Math.min(limit.exponent, used.exponent);
    if (used.coefficient * 10n ** BigInt(used.exponent - scale) >= limit.coefficient * 10n ** BigInt(limit.exponent - scale))
      errors.push({ code: 'capacity-limit', text: 'NodePool has reached its ' + name + ' limit' });
  }
});
