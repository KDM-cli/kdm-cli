/**
 * Text anonymization utilities for redacting sensitive Kubernetes resource names
 * and namespaces from prompts before sending them to AI providers.
 */

/** Mapping between original values and their masked placeholders. */
export interface AnonymizeMapping {
  original: string;
  placeholder: string;
}

/** Result of an anonymization pass containing the masked text and the mapping. */
export interface AnonymizeResult {
  text: string;
  mapping: AnonymizeMapping[];
}

/**
 * Pattern matching common Kubernetes resource name formats
 * (e.g. my-app-6d8f7b-abc12, kube-system, redis-master-0).
 */
const K8S_NAME_PATTERN = /\b([a-z][\da-z]*(?:-[\da-z]+){1,})\b/g;

/**
 * Replaces Kubernetes resource names and namespaces with stable masked placeholders.
 * Each unique name maps to MASKED_0, MASKED_1, etc.
 * @param text The raw text containing sensitive resource names.
 * @returns The anonymized text and the reversible mapping.
 */
export function anonymize(text: string, identities?: readonly string[]): AnonymizeResult {
  const masker = createIdentityMasker(identities);
  const masked = masker.mask(text);
  return { text: masked, mapping: Array.from(masker.seen, ([original, placeholder]) => ({ original, placeholder })) };
}

/** Keep one private placeholder map across a prompt and its tool responses. */
export function createIdentityMasker(identities?: readonly string[]) {
  const seen = new Map<string, string>();
  let counter = 0;

  const literals = [...new Set(identities?.filter(Boolean))].sort((a, b) => b.length - a.length || a.localeCompare(b));
  const escaped = literals.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = identities ? new RegExp('(?<![a-zA-Z0-9_-])(?:' + (escaped.join('|') || '(?!)') + ')(?![a-zA-Z0-9_-])', 'g') : K8S_NAME_PATTERN;
  const mask = (value: string) => value.replace(pattern, (match) => {
    const existing = seen.get(match);
    if (existing) return existing;
    const placeholder = `MASKED_${counter++}`;
    seen.set(match, placeholder);
    return placeholder;
  });

  const restore = (value: string) => deanonymize(value,
    Array.from(seen, ([original, placeholder]) => ({ original, placeholder })));
  return { mask, restore, seen };
}

/**
 * Restores original names in AI response text by replacing masked placeholders.
 * @param text The AI response text containing masked placeholders.
 * @param mapping The mapping from anonymize() to reverse.
 * @returns Text with original names restored.
 */
export function deanonymize(text: string, mapping: AnonymizeMapping[]): string {
  const originals = new Map(mapping.map(entry => [entry.placeholder, entry.original]));
  return text.replace(/MASKED_\d+/g, placeholder => originals.get(placeholder) ?? placeholder);
}
