/** Keep the selected row visible when a terminal list is taller than its viewport. */
export function listStart(selected: number, total: number, limit: number): number {
  return Math.max(0, Math.min(selected - limit + 1, total - limit));
}
