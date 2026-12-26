/** Cached explanations are stored in a versioned envelope. */
export const encodeExplanation = (text: string): string => JSON.stringify({ version: 1, text });

/** Returns the explanation in a stored entry, or null when the entry has another format. */
export function cachedExplanation(raw: string): string | null {
  try {
    const entry = JSON.parse(raw);
    return entry?.version === 1 && typeof entry.text === 'string' ? entry.text : null;
  } catch {
    return null;
  }
}
