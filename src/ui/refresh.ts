/**
 * How long a timed refresh may run before the next tick replaces it. Ticks that arrive
 * sooner are skipped: superseding a slow refresh would discard its result every time,
 * and the screen would never show anything.
 */
export const REFRESH_STALE_MS = 30000;
